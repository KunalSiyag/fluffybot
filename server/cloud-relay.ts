// A cloud desktop (a GMI sandbox) accepts no inbound connections: this side hands out
// single-use tokens, the sandbox's fluffybot-vnc-relay dials out to
// /api/computer-relay/<token>, and the parked socket becomes the upstream for one
// /api/desktop-viewer/cloud/<botId>/websockify viewer (routes/desktop-viewer.ts splices
// the browser's own upgrade request onto it). The token is the only credential on the
// relay route — it crosses no trust boundary (minted for one bot, sent to one sandbox
// over the exec API, usable once, dead in a minute). The VNC password never leaves the
// owner's session: the server reads it over the exec API and hands it to the viewer page
// like it does for Local VMs.
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { desktopViewerUrl, type DesktopConnection } from "./routes/desktop-viewer.ts";
import type { Upgrades } from "./routes/upgrades.ts";
import { sandboxCommand, sandboxFolder } from "./sandbox-commands.ts";

const ROUTE = /^\/api\/computer-relay\/([A-Za-z0-9_-]{43})$/;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const TOKEN_TTL_MS = 60_000;
/** Matches the relay's own viewer wait; an unclaimed parked socket dies with it. */
const PARK_MS = 120_000;
const MAX_TOKENS = 64;
const PASSWORD_TTL_MS = 5 * 60_000;
export const VNC_PASSWORD_COMMAND = `cat ${sandboxFolder("/var/lib")}/vnc-password`;
const RELAY_WAIT_MS = 25_000;

const unavailable = (message: string, status = 502) => Object.assign(new Error(message), { status });

export interface CloudRelay {
  owns(path: string): boolean;
  /** Pre-gate upgrade handler for owns() paths: answers 101 and parks the socket, or refuses. Never leaks whether a token exists. */
  answer(req: IncomingMessage, res: ServerResponse): void;
  mint(botId: string): string | null;
  /** The relayed socket for a freshly minted token, once the sandbox has dialed in. */
  waitParked(token: string, timeoutMs?: number): Promise<Socket | null>;
  closeAll(): void;
}

export function createCloudRelay(deps: { upgrades: Upgrades }): CloudRelay {
  const tokens = new Map<string, { botId: string; expiresAt: number }>();
  const parked = new Map<string, { socket: Socket; botId: string; timer: NodeJS.Timeout }>();
  deps.upgrades.route((path) => ROUTE.test(path));

  const sweep = () => {
    const now = Date.now();
    for (const [token, entry] of tokens) if (entry.expiresAt <= now) tokens.delete(token);
  };

  const dropParked = (token: string) => {
    const entry = parked.get(token);
    if (!entry) return;
    parked.delete(token);
    clearTimeout(entry.timer);
    entry.socket.destroy();
  };

  return {
    owns: (path) => ROUTE.test(path),

    answer(req, res) {
      const refuse = () => {
        if (!res.headersSent) res.writeHead(404, { "content-type": "text/plain" }).end();
        else res.socket?.destroy();
      };
      const token = ROUTE.exec(new URL(req.url ?? "", "http://localhost").pathname)?.[1];
      const pending = token ? tokens.get(token) : undefined;
      if (!token || !pending || pending.expiresAt <= Date.now()) return refuse();
      tokens.delete(token);
      const upgrade = deps.upgrades.pending(req);
      const key = req.headers["sec-websocket-key"];
      if (!upgrade || req.headers.upgrade?.toLowerCase() !== "websocket"
        || req.headers["sec-websocket-version"] !== "13"
        || typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key)
        || upgrade.head.length > 0) {
        return refuse();
      }
      const socket = upgrade.socket;
      upgrade.release();
      res.detachSocket(socket);
      const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.once("close", () => dropParked(token));
      socket.once("error", () => dropParked(token));
      const timer = setTimeout(() => dropParked(token), PARK_MS);
      timer.unref();
      parked.set(token, { socket, botId: pending.botId, timer });
    },

    mint(botId) {
      sweep();
      if (tokens.size >= MAX_TOKENS) return null;
      const token = randomBytes(32).toString("base64url");
      tokens.set(token, { botId, expiresAt: Date.now() + TOKEN_TTL_MS });
      return token;
    },

    async waitParked(token, timeoutMs = RELAY_WAIT_MS) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const entry = parked.get(token);
        if (entry) {
          parked.delete(token);
          clearTimeout(entry.timer);
          entry.socket.removeAllListeners("close");
          entry.socket.removeAllListeners("error");
          return entry.socket;
        }
        // A refused handshake or a dead sandbox never parks; stop waiting when the token can no longer arrive.
        if (!tokens.has(token) || Date.now() >= deadline) return null;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },

    closeAll() {
      for (const token of parked.keys()) dropParked(token);
      tokens.clear();
    },
  };
}

/** Resolves `/api/desktop-viewer/cloud/<botId>`: VNC password for the page, and for the
 * WebSocket leg a freshly started sandbox relay parked on a single-use token. */
export function createCloudDesktop(deps: {
  relay: CloudRelay;
  exec: (botId: string, command: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}) {
  const passwords = new Map<string, { password: string; at: number }>();

  async function vncPassword(botId: string): Promise<string> {
    const cached = passwords.get(botId);
    if (cached && cached.at + PASSWORD_TTL_MS > Date.now()) return cached.password;
    const out = await deps.exec(botId, VNC_PASSWORD_COMMAND);
    const password = out.exitCode === 0 ? out.stdout.trim() : "";
    if (!/^[!-~]{1,64}$/.test(password)) throw unavailable("the cloud desktop's VNC password is not readable");
    const truncated = password.slice(0, 8); // VNC auth never uses more
    passwords.set(botId, { password: truncated, at: Date.now() });
    return truncated;
  }

  async function resolve(botId: string, ctx: { origin: string | null; websocket: boolean }): Promise<DesktopConnection> {
    const password = await vncPassword(botId);
    if (!ctx.websocket) return { port: 0, password };
    if (!ctx.origin) throw unavailable("the server's own address is unknown", 409);
    const token = deps.relay.mint(botId);
    if (!token) throw unavailable("too many desktop relays are starting", 503);
    const url = `${ctx.origin.replace(/^http/, "ws")}/api/computer-relay/${token}`;
    const command = `setsid ${sandboxCommand("vnc-relay")} '${url.replaceAll("'", "'\\''")}' </dev/null >>${sandboxFolder("/var/log")}/relay.log 2>&1 & echo started`;
    const started = await deps.exec(botId, command).catch((error: unknown) => {
      throw unavailable(error instanceof Error ? error.message : "the cloud computer did not answer", 502);
    });
    if (started.exitCode !== 0 || !started.stdout.includes("started")) {
      throw unavailable("the desktop relay did not start on the cloud computer");
    }
    const socket = await deps.relay.waitParked(token);
    if (!socket) throw unavailable("the cloud desktop's relay did not connect back");
    return { port: 0, password, relay: socket, live: () => !socket.destroyed, touch: () => {} };
  }

  return { resolve };
}

/** Cloud computers open inside the app, session-authed, never as a public noVNC link. */
export function cloudJoinUrl<T>(origin: string | null, botId: string, result: T): T {
  if (!origin || !result || typeof result !== "object" || !("joinUrl" in result) || typeof result.joinUrl !== "string" || !result.joinUrl) {
    return result;
  }
  return { ...result, joinUrl: new URL(desktopViewerUrl(`cloud/${botId}`), origin).toString() };
}
