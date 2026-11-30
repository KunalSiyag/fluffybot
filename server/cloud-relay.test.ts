// The cloud desktop viewer path, end to end in-process: a real HTTP server with the real
// upgrade gate, the real desktop-viewer route and relay registry, the real sandbox
// fluffybot-vnc-relay as a child process, and a fake x11vnc. Only the sandbox exec API and
// the bot store are faked.
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import net, { type Socket } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudJoinUrl, createCloudDesktop, createCloudRelay, VNC_PASSWORD_COMMAND } from "./cloud-relay.ts";
import { sandboxCommand } from "./sandbox-commands.ts";
import { createDesktopViewer } from "./routes/desktop-viewer.ts";
import { createUpgrades } from "./routes/upgrades.ts";

const RELAY_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../sandbox/rootfs/usr/local/bin/fluffybot-vnc-relay");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const accept = (key: string) => createHash("sha1").update(key + WS_GUID).digest("base64");

const ADMIN = { kind: "session", scopes: ["admin"], via: "cookie", session: { id: "s1" } } as never;

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

interface Harness {
  server: Server;
  port: number;
  relay: ReturnType<typeof createCloudRelay>;
  execCalls: string[];
  children: ChildProcess[];
  vnc: net.Server;
}

/** exec fake: answers the password read, and for a relay start spawns the real script against this server. */
async function startHarness(vncPort: number): Promise<Harness> {
  const upgrades = createUpgrades();
  const relay = createCloudRelay({ upgrades });
  const execCalls: string[] = [];
  const children: ChildProcess[] = [];
  const desktop = createCloudDesktop({
    relay,
    exec: async (_botId, command) => {
      execCalls.push(command);
      if (command === VNC_PASSWORD_COMMAND) return { exitCode: 0, stdout: "topsecret9\n", stderr: "" };
      const url = command.startsWith(`setsid ${sandboxCommand("vnc-relay")} '`) ? / '(ws[^']+)'/.exec(command)?.[1] : undefined;
      if (!url) return { exitCode: 1, stdout: "", stderr: "bad command" };
      const child = spawn(process.execPath, [RELAY_SCRIPT, url], { env: { ...process.env, FLUFFYBOT_VNC_PORT: String(vncPort) } });
      children.push(child);
      return { exitCode: 0, stdout: "started\n", stderr: "" };
    },
  });
  const viewer = createDesktopViewer({
    upgrades,
    target: (id) => id === "cloud/bot1"
      ? { key: id, resolve: (ctx) => desktop.resolve("bot1", ctx ?? { origin: null, websocket: false }) }
      : undefined,
    live: () => true,
  });
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "", "http://localhost");
    if (relay.owns(url.pathname)) { relay.answer(req, res); return; }
    await viewer.route({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth: ADMIN, json,
      readBody: () => Promise.resolve(undefined) } as never);
  };
  const server = createServer((req, res) => void handle(req, res));
  upgrades.attach(server, handle);
  const port = await new Promise<number>((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve((server.address() as net.AddressInfo).port)));
  return { server, port, relay, execCalls, children, vnc: null as never };
}

function httpGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.on("error", reject);
    socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => { buffer = Buffer.concat([buffer, chunk]); });
    socket.on("close", () => {
      const text = buffer.toString("latin1");
      resolve({ status: Number(/^\S+ (\d+)/.exec(text)?.[1]), body: text.split("\r\n\r\n")[1] ?? "" });
    });
  });
}

function maskedFrame(opcode: number, payload: string | Buffer): Buffer {
  const body = Buffer.from(payload as string);
  const mask = randomBytes(4);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}

function readFrame(socket: Socket): Promise<{ opcode: number; payload: Buffer }> {
  return new Promise((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      if (chunk.length < 3) return reject(new Error("short frame"));
      socket.off("data", onData);
      resolve({ opcode: chunk[0] & 0x0f, payload: chunk.subarray(2, 2 + (chunk[1] & 0x7f)) });
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

describe("cloud relay registry", () => {
  let harness: Harness | undefined;
  afterEach(() => {
    for (const child of harness?.children ?? []) child.kill();
    harness?.relay.closeAll();
    harness?.server.close();
    harness = undefined;
  });

  it("answers a claimed token with 101 and parks the socket; unknown, replayed or unauthenticated tokens get a plain 404", async () => {
    const vnc = net.createServer(() => {});
    await new Promise<void>((r) => vnc.listen({ port: 0, host: "127.0.0.1" }, () => r()));
    harness = await startHarness((vnc.address() as net.AddressInfo).port);
    const { port, relay } = harness;

    const token = relay.mint("bot1")!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const bad = await httpGet(port, "/api/computer-relay/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    expect(bad.status).toBe(404);

    // A real upgrade with a good token: 101, then the socket sits parked for waitParked.
    const socket = net.connect(port, "127.0.0.1");
    const key = randomBytes(16).toString("base64");
    socket.write(`GET /api/computer-relay/${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    const head = await new Promise<string>((resolve) => {
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("latin1");
        if (buffer.includes("\r\n\r\n")) resolve(buffer);
      });
    });
    expect(head).toContain("101");
    expect(head).toContain(accept(key));

    const parked = await relay.waitParked(token, 1_000);
    expect(parked).not.toBeNull();
    parked!.destroy();
    socket.destroy();

    // The token was single-use: a replay is a 404, not a second parking.
    const replay = net.connect(port, "127.0.0.1");
    const replayKey = randomBytes(16).toString("base64");
    replay.write(`GET /api/computer-relay/${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${replayKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    const replayAnswer = await new Promise<string>((resolve) => {
      let buffer = "";
      replay.on("data", (chunk) => {
        buffer += chunk.toString("latin1");
        if (buffer.includes("\r\n\r\n")) resolve(buffer);
      });
    });
    expect(replayAnswer).toContain("404");
    replay.destroy();
    vnc.close();
  });
});

describe("cloud desktop viewer", () => {
  let harness: Harness | undefined;
  let vnc: net.Server | undefined;
  afterEach(() => {
    for (const child of harness?.children ?? []) child.kill();
    harness?.relay.closeAll();
    harness?.server.close();
    vnc?.close();
    harness = undefined;
  });

  it("hands the session the VNC password, then splices the browser onto the sandbox's outbound relay", async () => {
    // Fake x11vnc: RFB banner on connect, HELLO -> WORLD.
    vnc = net.createServer((socket) => {
      // Windows resets the sockets of a killed process: afterEach kills the relay that dialed this one.
      socket.on("error", () => {});
      socket.write("RFB 003.008\n");
      socket.on("data", (data) => { if (data.toString("latin1") === "HELLO") socket.write("WORLD"); });
    });
    await new Promise<void>((r) => vnc!.listen({ port: 0, host: "127.0.0.1" }, () => r()));
    harness = await startHarness((vnc.address() as net.AddressInfo).port);
    const { port } = harness;

    // The page's password probe: truncated to the 8 characters VNC auth uses, no relay started.
    const probe = await httpGet(port, "/api/desktop-viewer/cloud/bot1");
    expect(probe.status).toBe(200);
    expect(JSON.parse(probe.body)).toEqual({ password: "topsecre" });
    expect(harness.execCalls).toEqual([VNC_PASSWORD_COMMAND]);

    // The WebSocket leg: the server must start the relay (second exec) and splice.
    const socket = net.connect(port, "127.0.0.1");
    const key = randomBytes(16).toString("base64");
    socket.write(`GET /api/desktop-viewer/cloud/bot1/websockify HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    const head = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no handshake answer")), 20_000);
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("latin1");
        if (buffer.includes("\r\n\r\n")) { clearTimeout(timer); resolve(buffer); }
      });
      socket.on("error", reject);
    });
    expect(head).toContain("101");
    expect(head).toContain(accept(key));
    expect(harness.execCalls.some((command) => command.includes("/api/computer-relay/"))).toBe(true);

    const banner = await readFrame(socket);
    expect([banner.opcode, banner.payload.toString("latin1")]).toEqual([0x2, "RFB 003.008\n"]);
    socket.write(maskedFrame(0x2, "HELLO"));
    const world = await readFrame(socket);
    expect([world.opcode, world.payload.toString("latin1")]).toEqual([0x2, "WORLD"]);
    socket.destroy();
  }, 30_000);

  it("refuses a bot without a cloud computer", async () => {
    const vncServer = net.createServer(() => {});
    await new Promise<void>((r) => vncServer.listen({ port: 0, host: "127.0.0.1" }, () => r()));
    harness = await startHarness((vncServer.address() as net.AddressInfo).port);
    const answer = await httpGet(harness.port, "/api/desktop-viewer/cloud/other-bot");
    expect(answer.status).toBe(404);
    vncServer.close();
  });
});

describe("cloudJoinUrl", () => {
  it("points join links at the in-app viewer on the request's origin", () => {
    expect(cloudJoinUrl("https://fluffybot.example.com", "bot1", { joinUrl: "https://6080-x.example/vnc.html", state: "running" }))
      .toEqual({ joinUrl: "https://fluffybot.example.com/desktop-viewer#target=cloud%2Fbot1", state: "running" });
    expect(cloudJoinUrl(null, "bot1", { joinUrl: "https://6080-x.example/vnc.html" })).toEqual({ joinUrl: "https://6080-x.example/vnc.html" });
    expect(cloudJoinUrl("https://fluffybot.example.com", "bot1", { ok: true })).toEqual({ ok: true });
  });
});
