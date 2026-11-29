/**
 * Moving a FluffyBot's whole home (chats, bots, saved keys, engine sign-ins) from one container to the next.
 *
 * GMI keeps nothing of a container that is replaced or reconfigured
 * (https://docs.gmicloud.ai/cluster-engine/resources/containers), so a new release cannot reuse the old disk: the new
 * container asks the old one for its home, and only then starts. The old one stops writing before it answers and
 * stays stopped, so nothing is written to a home that has already left; it resumes by itself when the move is not
 * confirmed.
 *
 * Security: the archive holds every credential this FluffyBot has. Every route that reads or replaces it takes the GMI
 * key this FluffyBot runs on, compared in constant time, and the edge is the only way in.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

import { HANDOVER_ARCHIVE_HEADERS, HANDOVER_PATH, HANDOVER_PATHS, handoverStatus } from "../shared/gmi-fluffybot.ts";
import { adoptLegacyLayout } from "./fluffybot-legacy-home.ts";

export { HANDOVER_PATH };
export const HANDOVER_PORT = "8797";
const STAGING = ".fluffybot-handover-incoming";
const ADOPTED_MARKER = "handover-adopted.json";
const MOVED_MARKER = "handover-moved.json";
const GAVE_UP_MARKER = "handover-gave-up.json";
const RESTORED_MARKER = "handover-restored.json";
/** A home sent in parts gathers here until its last part arrives. */
const ARCHIVE = ".fluffybot-handover-archive";
/** One part of a home sent in parts: small enough that the platform's front door never cuts its request off. */
export const HANDOVER_PART_MAX_BYTES = 16 * 1024 * 1024;

export type HandoverState =
  /** Waiting for the old FluffyBot's home; nothing else runs yet. */
  | "adopting"
  | "serving"
  /** Stopped and sending its home. */
  | "exporting"
  /** Stopped after sending its home, until the new FluffyBot confirms or the wait runs out. */
  | "handed-over"
  /** The new FluffyBot confirmed: this one stays stopped until its container is deleted. */
  | "moved";

/** What `GET /fluffybot/handover` (and each older address in HANDOVER_PATHS) answers, to anyone: no secret is in it. */
export interface HandoverStatus {
  version: 1;
  /** Changes with every start, so a FluffyBot looking for its old home among its person's FluffyBots can skip itself. */
  instance: string;
  state: HandoverState;
  /** Where this FluffyBot's home came from, once it has adopted one. */
  adopted?: { from: string; at: number };
  /** Where this FluffyBot's home went. */
  movedTo?: string;
  error?: string;
  /** Takes a home sent in parts (`PUT …/import/part`, then `POST …/import/finish`). */
  parts?: true;
  /** Its home came from a home backup made at this time, because no FluffyBot could send it live. */
  restored?: { at: string };
}

export interface HandoverWriters {
  /** Starts everything that writes under the home. */
  start(): void;
  /** Stops it and resolves once nothing writes any more; safe to call when already stopped. */
  stop(): Promise<void>;
}

export interface HandoverOptions {
  /** The directory that moves: the container user's home. */
  root: string;
  /** The FluffyBot state folder inside `root`, which must arrive for an archive to count. */
  stateDir: string;
  /** The GMI key this FluffyBot runs on, or "" while it has none. */
  key: () => string;
  /** Whether GMI says `key`'s account runs the FluffyBot served at `origin`: a newer key of the same account. */
  sameAccount?: (key: string, origin: string | null) => Promise<boolean>;
  writers: HandoverWriters;
  log: (line: string) => void;
  fetcher?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a stopped FluffyBot waits for the new one's confirmation before it runs again. */
  resumeAfterMs?: number;
  /** How long a new FluffyBot waits for the old one's home before it starts empty. */
  giveUpAfterMs?: number;
  retryMs?: number;
}

export interface Handover {
  server: Server;
  status(): HandoverStatus;
  /** Whether this FluffyBot already handed its home to another and must stay stopped. */
  moved(): boolean;
  /** Whether this FluffyBot already took, or already gave up waiting for, the home of the FluffyBot at `from`. */
  settled(from: string): boolean;
  /** Fetches the home of the FluffyBot at `from` and puts it in place. "fresh" when it never arrived. */
  adopt(from: string): Promise<"adopted" | "fresh">;
  /** The home was restored from the backup made at `backupAt` instead. */
  noteRestored(backupAt: string): void;
  close(): void;
}

/** Marks a response as a home archive, so an older FluffyBot answering the same path with a web page is not unpacked. */
const archiveHeaders: Record<string, string> = Object.fromEntries(HANDOVER_ARCHIVE_HEADERS.map((name) => [name, "1"]));
const isArchive = (response: Response) => HANDOVER_ARCHIVE_HEADERS.some((name) => response.headers.get(name) === "1");

/** The request's body, or null when it is longer than `max` bytes. */
async function bodyOf(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += (chunk as Buffer).length;
    if (length > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** The public address a request came through: the edge forwards the platform's Host and says it arrived over https. */
function requestOrigin(req: IncomingMessage): string | null {
  const host = String(req.headers.host ?? "").trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) return null;
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]!.trim().toLowerCase();
  return `${proto === "https" ? "https" : "http"}://${host}`;
}

/** An https origin and nothing else: the address is fetched with this FluffyBot's key in the request. */
export function handoverOrigin(value: string | undefined): string | null {
  const match = /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.exec(value?.trim() ?? "");
  return match ? match[0].replace(/\/$/, "").toLowerCase() : null;
}

export function createHandover(options: HandoverOptions): Handover {
  const { root, stateDir, writers, log } = options;
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const resumeAfterMs = options.resumeAfterMs ?? 15 * 60_000;
  const giveUpAfterMs = options.giveUpAfterMs ?? 20 * 60_000;
  const retryMs = options.retryMs ?? 10_000;
  const statePath = relative(root, stateDir);
  if (!statePath || statePath.startsWith("..")) throw new Error(`the FluffyBot state folder ${stateDir} is not inside ${root}`);
  const staging = join(root, STAGING);
  const adoptedFile = join(stateDir, ADOPTED_MARKER);
  const movedFile = join(stateDir, MOVED_MARKER);
  const gaveUpFile = join(stateDir, GAVE_UP_MARKER);
  const restoredFile = join(stateDir, RESTORED_MARKER);
  const archive = join(root, ARCHIVE);
  const archiveSize = () => {
    try {
      return statSync(archive).size;
    } catch {
      return 0;
    }
  };

  const moved = readJson<{ to?: string }>(movedFile);
  let state: HandoverState = moved ? "moved" : "serving";
  const instance = randomBytes(12).toString("hex");
  let movedTo = moved?.to;
  let error: string | undefined;
  let resumeTimer: NodeJS.Timeout | undefined;
  let unpacking = false;
  let arrived: (() => void) | undefined;
  let adoptingFrom: string | undefined;
  const failures: number[] = [];

  const status = (): HandoverStatus => {
    const adopted = readJson<{ from?: string; at?: number }>(adoptedFile);
    const restored = readJson<{ at?: string }>(restoredFile);
    return {
      version: 1,
      instance,
      state,
      ...(adopted?.from ? { adopted: { from: adopted.from, at: adopted.at ?? 0 } } : {}),
      ...(restored?.at ? { restored: { at: restored.at } } : {}),
      ...(movedTo ? { movedTo } : {}),
      ...(error ? { error } : {}),
      parts: true,
    };
  };

  const send = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  /**
   * Security: the request carries this FluffyBot's own key, or a key GMI says belongs to the account that runs this
   * FluffyBot at the address the request came through; a guess costs a slot in a small per-minute budget.
   */
  const authorized = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const cutoff = now() - 60_000;
    while (failures.length && failures[0]! < cutoff) failures.shift();
    if (failures.length >= 5) {
      send(res, 429, { error: "too many attempts; try again in a minute" });
      return false;
    }
    const own = options.key();
    const offered = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1] ?? "";
    if (own && offered && timingSafeEqual(digest(offered), digest(own))) return true;
    if (offered && options.sameAccount && await options.sameAccount(offered, requestOrigin(req)).catch(() => false)) return true;
    failures.push(now());
    send(res, 401, { error: "a GMI key of the account that runs this FluffyBot is required" });
    return false;
  };

  const resume = (why: string) => {
    clearTimeout(resumeTimer);
    resumeTimer = undefined;
    rmSync(movedFile, { force: true });
    movedTo = undefined;
    state = "serving";
    log(`handover: ${why}; running again`);
    writers.start();
  };

  const waitForConfirmation = () => {
    state = "handed-over";
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => resume("the new FluffyBot did not confirm the move"), resumeAfterMs);
    resumeTimer.unref();
  };

  const sendHome = async (res: ServerResponse) => {
    clearTimeout(resumeTimer);
    state = "exporting";
    log("handover: stopping to send this FluffyBot's home to its replacement");
    await writers.stop();
    res.writeHead(200, { "content-type": "application/gzip", "cache-control": "no-store", ...archiveHeaders });
    const tar = spawn("tar", ["-C", root, "-cf", "-", `--exclude=./${STAGING}`, `--exclude=./${ARCHIVE}`, "."], { stdio: ["ignore", "pipe", "pipe"] });
    let complaint = "";
    tar.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-400); });
    const exited = new Promise<number>((resolve) => tar.once("close", (code) => resolve(code ?? 1)));
    const gzip = createGzip({ level: 1 });
    res.once("close", () => tar.kill("SIGTERM"));
    let sent = false;
    try {
      await pipeline(tar.stdout, gzip, res, { end: false });
      sent = (await exited) === 0;
    } catch {
      sent = false;
    }
    // A cut connection is the only failure the other side can see once the body has begun.
    if (sent) res.end();
    else res.destroy();
    log(sent ? "handover: home sent; waiting for the new FluffyBot to confirm" : `handover: the home could not be sent${complaint ? ` (${complaint.trim()})` : ""}`);
    waitForConfirmation();
  };

  const unpack = async (archive: Readable): Promise<void> => {
    if (unpacking) throw new Error("another archive is being unpacked");
    unpacking = true;
    try {
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      const tar = spawn("tar", ["-C", staging, "-xzf", "-"], { stdio: ["pipe", "ignore", "pipe"] });
      let complaint = "";
      tar.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-400); });
      const exited = new Promise<number>((resolve) => tar.once("close", (code) => resolve(code ?? 1)));
      await pipeline(archive, tar.stdin).catch(() => undefined);
      if ((await exited) !== 0) throw new Error(`the archive is incomplete or damaged${complaint ? `: ${complaint.trim()}` : ""}`);
      adoptLegacyLayout(staging, root, stateDir);
      if (!existsSync(join(staging, statePath))) throw new Error("the archive holds no FluffyBot data");
      for (const entry of readdirSync(staging)) {
        rmSync(join(root, entry), { recursive: true, force: true });
        renameSync(join(staging, entry), join(root, entry));
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
      unpacking = false;
    }
  };

  const markAdopted = (from: string) => {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    rmSync(movedFile, { force: true });
    writeFileSync(adoptedFile, `${JSON.stringify({ from, at: now() })}\n`, { mode: 0o600 });
  };

  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0]!.replace(/\/+$/, "");
    const base = HANDOVER_PATHS.find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    const route = `${req.method} ${base ? path.slice(base.length) || "/" : "?"}`;
    void (async () => {
      if (route === "GET /") return send(res, 200, status());
      if (route === "POST /check") {
        if (!(await authorized(req, res))) return;
        return send(res, 200, status());
      }
      if (route === "POST /export") {
        if (!(await authorized(req, res))) return;
        if (state !== "serving" && state !== "handed-over") return send(res, 409, { error: `this FluffyBot is ${state}`, state });
        return sendHome(res);
      }
      if (route === "POST /done") {
        if (!(await authorized(req, res))) return;
        if (state !== "handed-over" && state !== "moved") return send(res, 409, { error: `this FluffyBot is ${state}`, state });
        let raw = "";
        for await (const chunk of req) raw = (raw + String(chunk)).slice(0, 2_000);
        let to: string | null = null;
        try {
          to = handoverOrigin((JSON.parse(raw) as { to?: string }).to);
        } catch {
          to = null;
        }
        clearTimeout(resumeTimer);
        resumeTimer = undefined;
        state = "moved";
        movedTo = to ?? undefined;
        mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        writeFileSync(movedFile, `${JSON.stringify({ to, at: now() })}\n`, { mode: 0o600 });
        log(`handover: this FluffyBot moved${to ? ` to ${to}` : ""}; it stays stopped until its container is deleted`);
        return send(res, 200, status());
      }
      if (route === "POST /cancel") {
        if (!(await authorized(req, res))) return;
        if (state === "handed-over" || state === "moved") resume("the move was cancelled");
        return send(res, 200, status());
      }
      if (route === "PUT /import/part") {
        if (!(await authorized(req, res))) return;
        if (state !== "adopting") return send(res, 409, { error: `this FluffyBot is ${state}; only one that is waiting for a home takes one`, state });
        const offset = Number(new URL(req.url ?? "/", "http://handover").searchParams.get("offset"));
        if (!Number.isSafeInteger(offset) || offset < 0) return send(res, 400, { error: "offset must be a whole number of bytes" });
        const part = await bodyOf(req, HANDOVER_PART_MAX_BYTES);
        if (!part) return send(res, 413, { error: `a part is at most ${HANDOVER_PART_MAX_BYTES} bytes` });
        if (offset === 0) rmSync(archive, { force: true });
        const size = archiveSize();
        // A part sent again because its answer was lost is already here.
        if (offset > 0 && offset + part.length <= size) return send(res, 200, { size });
        if (offset !== size) return send(res, 409, { error: `the next part starts at byte ${size}`, size });
        appendFileSync(archive, part, { mode: 0o600 });
        return send(res, 200, { size: size + part.length });
      }
      if (route === "POST /import/finish") {
        if (!(await authorized(req, res))) return;
        if (state !== "adopting") return send(res, 409, { error: `this FluffyBot is ${state}; only one that is waiting for a home takes one`, state });
        const bytes = Number((JSON.parse((await bodyOf(req, 2_000))?.toString("utf8") || "{}") as { bytes?: unknown }).bytes);
        const size = archiveSize();
        if (!size || size !== bytes) return send(res, 422, { error: `the home arrived with ${size} of ${bytes} bytes`, size });
        try {
          await unpack(createReadStream(archive));
        } catch (cause) {
          return send(res, 422, { error: cause instanceof Error ? cause.message : String(cause) });
        } finally {
          rmSync(archive, { force: true });
        }
        markAdopted(adoptingFrom ?? "sent by hand");
        log(`handover: ${adoptingFrom ? `${adoptingFrom}'s home` : "a home"} was sent here in parts through the app that started this FluffyBot and is in place`);
        arrived?.();
        return send(res, 200, status());
      }
      if (route === "PUT /import") {
        if (!(await authorized(req, res))) return;
        if (state !== "adopting") return send(res, 409, { error: `this FluffyBot is ${state}; only one that is waiting for a home takes one`, state });
        try {
          await unpack(req);
        } catch (cause) {
          return send(res, 422, { error: cause instanceof Error ? cause.message : String(cause) });
        }
        markAdopted(adoptingFrom ?? "sent by hand");
        log(`handover: ${adoptingFrom ? `${adoptingFrom}'s home` : "a home"} was sent here through the app that started this FluffyBot and is in place`);
        arrived?.();
        return send(res, 200, status());
      }
      return send(res, 404, { error: "not found" });
    })().catch((cause: unknown) => {
      log(`handover: ${cause instanceof Error ? cause.message : String(cause)}`);
      if (!res.headersSent) send(res, 500, { error: "the handover failed" });
      else res.destroy();
    });
  });

  return {
    server,
    status,
    moved: () => state === "moved",
    settled: (from) => readJson<{ from?: string }>(adoptedFile)?.from === from || readJson<{ from?: string }>(gaveUpFile)?.from === from,
    async adopt(from) {
      state = "adopting";
      adoptingFrom = from;
      error = undefined;
      let landed = false;
      const pushed = new Promise<void>((resolve) => { arrived = () => { landed = true; resolve(); }; });
      const deadline = now() + giveUpAfterMs;
      log(`handover: fetching this FluffyBot's home from ${from}`);
      while (!landed && now() < deadline) {
        try {
          const path = (await handoverStatus(from, fetcher))?.path ?? HANDOVER_PATH;
          const response = await fetcher(`${from}${path}/export`, { method: "POST", headers: { authorization: `Bearer ${options.key()}` } });
          if (landed) break;
          if (response.ok && response.body && isArchive(response)) {
            await unpack(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]));
            markAdopted(from);
            landed = true;
            await fetcher(`${from}${path}/done`, {
              method: "POST",
              headers: { authorization: `Bearer ${options.key()}`, "content-type": "application/json" },
              body: JSON.stringify({}),
            }).catch(() => undefined);
            break;
          }
          await response.body?.cancel().catch(() => undefined);
          error = response.ok || response.status === 404 || response.status === 405
            ? "the old FluffyBot is from before updates kept your data, so it cannot send its home by itself"
            : response.status === 401
              ? "the old FluffyBot runs on a different GMI key"
              : response.status === 429 && error
                ? error
                : `the old FluffyBot answered ${response.status}`;
        } catch (cause) {
          error = landed ? undefined : `the old FluffyBot could not be reached or its home did not arrive whole (${cause instanceof Error ? cause.message : String(cause)})`;
        }
        if (!landed) await Promise.race([sleep(retryMs), pushed]);
      }
      arrived = undefined;
      adoptingFrom = undefined;
      rmSync(archive, { force: true });
      state = "serving";
      if (landed) {
        error = undefined;
        log("handover: the home is in place");
        return "adopted";
      }
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(gaveUpFile, `${JSON.stringify({ from, at: now(), error })}\n`, { mode: 0o600 });
      log(`handover: gave up waiting for the old FluffyBot's home (${error ?? "no answer"}); starting empty`);
      return "fresh";
    },
    noteRestored(backupAt) {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(restoredFile, `${JSON.stringify({ at: backupAt })}\n`, { mode: 0o600 });
    },
    close() {
      clearTimeout(resumeTimer);
      server.close();
    },
  };
}

