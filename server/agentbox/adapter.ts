// Speaks the subset of Boat's v1 API that server/boat.ts uses (docs/fluffybot/boat-contract.md) and runs it on GMI Agentbox
// sandboxes (docs/fluffybot/agentbox-api.md), so the server needs only FLUFFYBOT_BOAT_API pointed here and this adapter's token.
//
// Identity lives in Agentbox itself: every sandbox is launched with metadata {fluffybot:"1", boat_id, boat_name}, so a
// restarted adapter rebuilds its map from a metadata-filtered list; a computer marked under an earlier name counts too. Boat's create takes no name and the server names the
// computer with a PATCH right after, so the Agentbox launch waits for that PATCH; until then the computer only exists here.
//
// With snapshots on, a computer's disk outlives GMI's pause retention: it is snapshotted before it sleeps and shortly
// before its lifetime ends, and once GMI has reclaimed the sandbox the computer reads as asleep and wakes by launching
// its newest snapshot under the same Boat id. Snapshots carry the same metadata, so this too survives a restart.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import {
  AgentboxError,
  executionFinished,
  executionId,
  sandboxStatus,
  validateSandboxPath,
  type AgentboxAgent,
  type AgentboxClient,
  type AgentboxExecution,
  type AgentboxPage,
  type AgentboxSandbox,
  type AgentboxSnapshot,
} from "./client.ts";
import { AGENTD_SOURCE, AGENTD_VERSION } from "./agentd.ts";
import { ChannelLost, openAgentChannel, webSocketShell, type AgentChannel, type ShellConnect } from "./shell-channel.ts";
import { withLegacySandboxCommand } from "../sandbox-commands.ts";
import { PRODUCT_ID } from "../../shared/brand.ts";
import { LEGACY_SANDBOX_MARKS, LEGACY_SANDBOX_TEMPLATES } from "../../shared/legacy-names.ts";

const BOAT_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const BOAT_ID = /^bx_[23456789abcdefghjkmnpqrstuvwxyz]{8}$/;
const OPERATION_ID = /^bdop_[a-f0-9]{32}$/;
const SAFE_CODE = /^[a-z0-9_]{1,64}$/;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_UPLOAD_JSON_BYTES = 96 * 1024 * 1024;
const MAX_COMMAND_LENGTH = 64 * 1024;
const MAX_REMEMBERED = 4_096;
const SYNC_WAIT_SECONDS = 25;
const SNAPSHOT_LIST_TTL_MS = 30_000;
const SNAPSHOT_DELETE_RETRY_MS = 30_000;
const SNAPSHOT_DELETE_ATTEMPTS = 10;
const CHANNEL_RETRY_MS = 60_000;
const STOPGAP_AGENT_MS = 5 * 60_000;
/** Bigger files are slow through a PTY (about 1 MB/s), so they go over the data-plane HTTP API. */
const CHANNEL_READ_MAX_BYTES = 1024 * 1024;
const AGENTD_PATH = `/tmp/fluffybot-agentd-${AGENTD_VERSION}.cjs`;
/** The metadata key (value "1") a bot's computer is launched and snapshotted with, then every key that has marked one. */
const MARK = PRODUCT_ID;
const MARKS: readonly string[] = [MARK, ...LEGACY_SANDBOX_MARKS];
const isMarked = (metadata: Record<string, string>) => MARKS.some((mark) => metadata[mark] === "1");

type SnapshotCalls = Required<Pick<AdapterOptions["client"], "createSnapshot" | "getSnapshot" | "listSnapshots" | "deleteSnapshot">>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface AdapterOptions {
  client: Pick<AgentboxClient,
    "getAgent" | "launch" | "getSandbox" | "listSandboxes" | "deleteSandbox" | "pause" | "resume"
    | "execute" | "getExecution" | "cancelExecution" | "uploadFile" | "downloadFile"> & {
    /** Sandbox v2 clients implement this (metadata PATCH), which makes renames after launch work. */
    updateMetadata?(id: string, metadata: Record<string, string>): Promise<unknown>;
    createSnapshot?(sandboxId: string, metadata: Record<string, string>, idempotencyKey: string): Promise<AgentboxSnapshot>;
    getSnapshot?(id: string): Promise<AgentboxSnapshot>;
    listSnapshots?(options: { page?: number; pageSize?: number }): Promise<AgentboxPage<AgentboxSnapshot>>;
    deleteSnapshot?(id: string): Promise<void>;
    openShell?(id: string): Promise<{ url: string; token: string }>;
    closeShell?(id: string): Promise<void>;
  };
  /** Shared secret the server sends as its Boat token. */
  token: string;
  /** Agent (template) slug the sandboxes launch from. */
  agent: string;
  instanceType?: string;
  snapshotId?: string;
  /** Overrides the Agent's own data center. */
  idc?: string;
  /** Pins an Agentbox lifetime. On v1, unset keeps the platform's auto-renewing default; on v2 an unset
   * lifetime defaults to 300 s there, so the v2 client sends its own default (24 h). Expiry deletes
   * the sandbox, or pauses it when autoPause is on. */
  timeoutSeconds?: number;
  /** Sandbox v2: pause instead of deleting when the lifetime expires (the v2 client defaults this on). */
  autoPause?: boolean;
  /** Sandbox v2: require a traffic token on port URLs; breaks plain browser links, so keep off for phones. */
  secure?: boolean;
  /** `{endpoint}`, `{host}`, `{port}`, `{id}`; default `{endpoint}/vnc.html?autoconnect=1&resize=scale`. */
  desktopUrlTemplate?: string;
  desktopPort?: number;
  /** Run after a resume or a launch from a snapshot, before the computer reports ready (both are cold starts that skip
   * the image's start command). */
  resumeCommand?: string;
  /** Sandbox v2: keep each computer's disk with snapshots (see the header). Needs a client with the snapshot calls. */
  snapshots?: boolean;
  /** How long before a running computer's lifetime ends it is snapshotted. Default 30 minutes. */
  snapshotLeadSeconds?: number;
  /** How long a snapshot may stay `creating` before the computer sleeps without it. Default 10 minutes. */
  snapshotWaitMs?: number;
  /** How often running computers are checked against snapshotLeadSeconds. Default 10 minutes. */
  sweepIntervalMs?: number;
  /** Sandbox v2: run commands and small file reads over one persistent shell connection per running computer, with
   * the data-plane API as the fallback. Needs a client with openShell and closeShell. */
  shellChannel?: boolean;
  /** Transport for the shell channel; defaults to a WebSocket. */
  shellConnect?: (url: string, token: string) => ShellConnect;
  /** Run in the background each time a computer's shell channel opens, to start slow apps before they are needed. */
  warmCommand?: string;
  /** Upper bound for one command when the caller never hangs up. */
  commandMaxMs?: number;
  pollIntervalMs?: number;
  /** A created computer the server never names is forgotten after this. */
  pendingTtlMs?: number;
  maxFileBytes?: number;
  log?: (line: string) => void;
  now?: () => number;
}

interface Pending {
  boxId: string;
  createdAt: number;
}

interface Known {
  taskId: string;
  name: string;
}

interface DeletionOperation {
  id: string;
  kind: "sandbox";
  targetId: string;
  status: "pending" | "processing" | "blocked" | "completed";
  stage: string | null;
  createdAt: string;
}

class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (value: string) => createHash("sha256").update(value).digest();

function tokenMatches(expected: string, header: string | undefined): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(header ?? "");
  if (!match) return false;
  return timingSafeEqual(sha256(expected), sha256(match[1].trim()));
}

function newBoatId(): string {
  let id = "bx_";
  for (let i = 0; i < 8; i += 1) id += BOAT_ID_ALPHABET[randomInt(BOAT_ID_ALPHABET.length)];
  return id;
}

function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as K);
}

/** Agentbox status → Boat state; null means the sandbox is gone for good (Boat would answer 404). */
export function boatStateFor(status: string): string | null {
  switch (status) {
    case "running":
      return "ready";
    case "pausing":
      return "archiving";
    case "paused":
      return "archived";
    case "error":
    case "failed":
      return "error";
    case "stopping":
    case "stopped":
    case "deleting":
    case "deleted":
      return null;
    default:
      // pending, creating, starting, resuming and anything new: still coming up.
      return "provisioning";
  }
}

function metadataOf(sandbox: AgentboxSandbox): Record<string, string> {
  const raw = sandbox.metadata;
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function validName(name: unknown): name is string {
  return typeof name === "string" && name.length > 0 && name.length <= 100 && !/[\r\n]/.test(name);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  send(res, status, { ok: false, message, error: { code: SAFE_CODE.test(code) ? code : "error", message } });
}

/** Agentbox failures in Boat's vocabulary. The adapter's own key being refused is a server fault, not the person's token. */
function translate(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof AgentboxError) {
    const code = (error.code ?? "").toLowerCase();
    const safe = SAFE_CODE.test(code) ? code : "agentbox_error";
    if (error.status === 0) return new HttpError(502, "agentbox_unreachable", "Agentbox could not be reached");
    if (error.status === 401 || error.status === 403) {
      return new HttpError(502, "agentbox_auth", "Agentbox rejected the adapter's GMI_AGENTBOX_API_KEY");
    }
    if (error.status >= 500) return new HttpError(502, safe, `Agentbox: ${error.message}`);
    if ([400, 404, 409, 410, 413, 422, 429].includes(error.status)) return new HttpError(error.status, safe, `Agentbox: ${error.message}`);
    return new HttpError(502, safe, `Agentbox: ${error.message}`);
  }
  return new HttpError(500, "internal", "adapter error");
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limit) throw new HttpError(413, "payload_too_large", "request body is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
  }
  throw new HttpError(400, "invalid_json", "request body must be a JSON object");
}

export function createAdapter(options: AdapterOptions) {
  const client = options.client;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const commandMaxMs = options.commandMaxMs ?? 15 * 60_000;
  const pendingTtlMs = options.pendingTtlMs ?? 10 * 60_000;
  const maxFileBytes = options.maxFileBytes ?? 64 * 1024 * 1024;
  const desktopPort = options.desktopPort ?? 6080;
  const desktopTemplate = options.desktopUrlTemplate ?? "{endpoint}/vnc.html?autoconnect=1&resize=scale";
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const snapshotWaitMs = options.snapshotWaitMs ?? 10 * 60_000;
  const snapshotLeadMs = (options.snapshotLeadSeconds ?? 30 * 60) * 1_000;
  const snapshotCalls: SnapshotCalls | null = options.snapshots
    && client.createSnapshot && client.getSnapshot && client.listSnapshots && client.deleteSnapshot
    ? client as SnapshotCalls
    : null;

  const pending = new Map<string, Pending>();
  const known = new Map<string, Known>();
  const deleted = new Map<string, true>();
  const idempotency = new Map<string, { boxId: string; at: number }>();
  const operations = new Map<string, DeletionOperation>();
  const launching = new Map<string, Promise<Known>>();
  const needsBoot = new Map<string, true>();
  const booting = new Map<string, Promise<void>>();
  /** Computers being snapshotted, then paused, after a stop: they read as archiving meanwhile. */
  const sleepJobs = new Map<string, Promise<void>>();
  /** Sandbox id → the end_at it was last snapshotted ahead of. */
  const leadSnapshots = new Map<string, string>();
  const chores = new Set<Promise<unknown>>();
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  let snapshotList: { at: number; items: AgentboxSnapshot[] } | null = null;
  const shellCalls = options.shellChannel && client.openShell && client.closeShell
    ? client as Required<Pick<AdapterOptions["client"], "openShell" | "closeShell">>
    : null;
  const shellConnect = options.shellConnect ?? webSocketShell;
  /** Sandbox id → its open command channel. */
  const channels = new Map<string, AgentChannel>();
  const channelJobs = new Map<string, Promise<void>>();
  const channelRetryAt = new Map<string, number>();
  let agentInfo: Promise<AgentboxAgent> | null = null;
  let stopgapUntil = 0;

  /**
   * The agent or Template computers launch from. While the configured one is missing or still building, one under an
   * earlier name serves, and the configured one is looked up again a few minutes later.
   */
  const agent = () => {
    if (agentInfo && stopgapUntil && now() > stopgapUntil) agentInfo = null;
    agentInfo ??= (async () => {
      stopgapUntil = 0;
      try {
        return await client.getAgent(options.agent);
      } catch (error) {
        if (!(error instanceof AgentboxError) || (error.status !== 404 && error.status !== 409)) throw error;
        for (const name of LEGACY_SANDBOX_TEMPLATES.filter((legacy) => legacy !== options.agent)) {
          const stopgap = await client.getAgent(name).catch(() => null);
          if (!stopgap) continue;
          stopgapUntil = now() + STOPGAP_AGENT_MS;
          log(`${options.agent} is ${error.status === 404 ? "missing" : "not ready"}; computers launch from ${name} meanwhile`);
          return stopgap;
        }
        throw error;
      }
    })().catch((error) => {
      agentInfo = null;
      throw error;
    });
    return agentInfo;
  };

  function livePending(boxId: string): Pending | null {
    const entry = pending.get(boxId);
    if (!entry) return null;
    if (now() - entry.createdAt > pendingTtlMs) {
      pending.delete(boxId);
      return null;
    }
    return entry;
  }

  function adopt(sandbox: AgentboxSandbox): { boxId: string; name: string } | null {
    const metadata = metadataOf(sandbox);
    if (!isMarked(metadata) || !BOAT_ID.test(metadata.boat_id ?? "")) return null;
    const boxId = metadata.boat_id;
    if (deleted.has(boxId)) return null;
    const name = metadata.boat_name ?? "";
    remember(known, boxId, { taskId: sandbox.id, name });
    return { boxId, name };
  }

  /** The Agentbox task behind a Boat id, or null when it was never launched or is gone. */
  async function resolve(boxId: string): Promise<Known | null> {
    if (deleted.has(boxId)) return null;
    const cached = known.get(boxId);
    if (cached) return cached;
    const inFlight = launching.get(boxId);
    if (inFlight) return inFlight.catch(() => null);
    for (const mark of MARKS) {
      const page = await client.listSandboxes({ metadata: { [mark]: "1", boat_id: boxId }, pageSize: 5 });
      for (const sandbox of page.items) {
        if (adopt(sandbox)?.boxId === boxId) return known.get(boxId) ?? null;
      }
    }
    return null;
  }

  /** Fresh task, or null when Agentbox no longer has it (404) or it stopped for good. */
  async function fetchTask(boxId: string, entry: Known): Promise<AgentboxSandbox | null> {
    try {
      const sandbox = await client.getSandbox(entry.taskId);
      if (boatStateFor(sandboxStatus(sandbox)) === null) return null;
      return sandbox;
    } catch (error) {
      if (error instanceof AgentboxError && (error.status === 404 || error.status === 410)) {
        known.delete(boxId);
        return null;
      }
      throw error;
    }
  }

  function runBoot(boxId: string, taskId: string): void {
    const command = options.resumeCommand;
    if (!command || booting.has(boxId)) return;
    const started = now();
    const job = (async () => {
      try {
        const result = await runToCompletion(taskId, withLegacySandboxCommand(command), { maxMs: 120_000 });
        log(`resume command on ${boxId} finished: ${result.status} exit=${result.exit_code ?? "?"}`);
      } catch (error) {
        log(`resume command on ${boxId} failed: ${error instanceof Error ? error.message : "error"}`);
      } finally {
        needsBoot.delete(boxId);
        booting.delete(boxId);
        log(`resume boot of ${boxId} took ${now() - started}ms`);
      }
    })();
    booting.set(boxId, job);
  }

  /** Boat's view of one sandbox; a resumed computer stays "provisioning" until its resume command has run. */
  function boatSandbox(boxId: string, name: string, sandbox: AgentboxSandbox) {
    let state = boatStateFor(sandboxStatus(sandbox)) ?? "error";
    if (sleepJobs.has(boxId) && state !== "error") state = "archiving";
    if (state === "ready" && needsBoot.has(boxId)) {
      runBoot(boxId, sandbox.id);
      state = "provisioning";
    }
    return { id: boxId, name, state, desktopAvailable: state === "ready" && desktopUrlFor(boxId, sandbox) !== null };
  }

  function desktopUrlFor(boxId: string, sandbox: AgentboxSandbox): string | null {
    // Sandbox v2 serves every port at https://{port}-{sandbox_key}.{domain}.
    const sandboxKey = typeof sandbox.sandbox_key === "string" ? sandbox.sandbox_key : "";
    const domain = typeof sandbox.domain === "string" ? sandbox.domain : "";
    if (sandboxKey && domain) {
      const endpoint = `https://${desktopPort}-${sandboxKey}.${domain}`;
      return desktopTemplate
        .replaceAll("{endpoint}", endpoint)
        .replaceAll("{host}", `${desktopPort}-${sandboxKey}.${domain}`)
        .replaceAll("{port}", String(desktopPort))
        .replaceAll("{id}", encodeURIComponent(boxId));
    }
    // A per-port URL wins if Agentbox ever reports one.
    for (const key of ["ports", "endpoints", "exposed_ports"]) {
      const list = sandbox[key];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const port = Number(record.port ?? record.container_port ?? record.target_port);
        const url = record.url ?? record.endpoint_url ?? record.public_url;
        if (port === desktopPort && typeof url === "string" && /^https?:\/\//.test(url)) {
          return `${url.replace(/\/+$/, "")}/vnc.html?autoconnect=1&resize=scale`;
        }
      }
    }
    const endpoint = typeof sandbox.endpoint_url === "string" ? sandbox.endpoint_url.replace(/\/+$/, "") : "";
    if (!endpoint) return null;
    let host = "";
    try {
      host = new URL(endpoint).host;
    } catch {
      return null;
    }
    return desktopTemplate
      .replaceAll("{endpoint}", endpoint)
      .replaceAll("{host}", host)
      .replaceAll("{port}", String(desktopPort))
      .replaceAll("{id}", encodeURIComponent(boxId));
  }

  async function launch(boxId: string, name: string): Promise<Known> {
    const info = options.snapshotId && options.idc ? null : await agent();
    const idcName = options.idc ?? (typeof info?.idc === "string" ? info.idc : undefined);
    if (!options.snapshotId && !idcName) throw new HttpError(502, "agentbox_config", "the Agentbox agent has no data center; set FLUFFYBOT_AGENTBOX_IDC");
    const { taskId } = await client.launch(info?.slug || options.agent, {
      idcName,
      instanceType: options.snapshotId ? undefined : (options.instanceType ?? "gmi.sandbox.small"),
      templateId: typeof info?.id === "string" ? info.id : undefined,
      snapshotId: options.snapshotId,
      timeoutSeconds: options.timeoutSeconds,
      autoPause: options.autoPause,
      secure: options.secure,
      displayName: name,
      metadata: { [MARK]: "1", boat_id: boxId, boat_name: name },
    });
    const entry = { taskId, name };
    remember(known, boxId, entry);
    log(`launched ${boxId} as Agentbox task ${taskId}`);
    return entry;
  }

  type CommandResult = AgentboxExecution & { timedOut?: boolean };

  function chore(job: Promise<unknown>): void {
    const tracked = job.catch((error) => log(message(error))).finally(() => chores.delete(tracked));
    chores.add(tracked);
  }

  /** This deployment's snapshots, newest first. Cached briefly: Boat lists computers often. */
  async function allSnapshots(): Promise<AgentboxSnapshot[]> {
    if (!snapshotCalls) return [];
    if (snapshotList && now() - snapshotList.at < SNAPSHOT_LIST_TTL_MS) return snapshotList.items;
    const items: AgentboxSnapshot[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const listed = await snapshotCalls.listSnapshots({ page, pageSize: 100 });
      items.push(...listed.items.filter((snapshot) => isMarked(snapshot.metadata) && BOAT_ID.test(snapshot.metadata.boat_id ?? "")));
      if (!listed.items.length || page * listed.page_size >= listed.total) break;
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    snapshotList = { at: now(), items };
    return items;
  }

  /** What a computer GMI has reclaimed wakes from: its newest ready snapshot, unless the computer was deleted. */
  async function restorable(boxId: string): Promise<AgentboxSnapshot | null> {
    if (!snapshotCalls || deleted.has(boxId)) return null;
    return (await allSnapshots()).find((snapshot) => snapshot.metadata.boat_id === boxId && snapshot.status === "ready") ?? null;
  }

  function sleepingFromSnapshot(boxId: string, snapshot: AgentboxSnapshot) {
    return { id: boxId, name: snapshot.metadata.boat_name ?? "", state: "archived", desktopAvailable: false };
  }

  /** A 409 means a sandbox launched from the snapshot is still active; with retry it is tried again later. */
  async function removeSnapshot(id: string, retry: boolean, attempt = 1): Promise<void> {
    try {
      await snapshotCalls?.deleteSnapshot(id);
    } catch (error) {
      if (error instanceof AgentboxError && (error.status === 404 || error.status === 410)) return;
      if (retry && error instanceof AgentboxError && error.status === 409 && attempt < SNAPSHOT_DELETE_ATTEMPTS) {
        const timer = setTimeout(() => {
          retryTimers.delete(timer);
          chore(removeSnapshot(id, true, attempt + 1));
        }, SNAPSHOT_DELETE_RETRY_MS);
        timer.unref?.();
        retryTimers.add(timer);
        return;
      }
      if (!(error instanceof AgentboxError && error.status === 409)) log(`deleting snapshot ${id} failed: ${message(error)}`);
    } finally {
      snapshotList = null;
    }
  }

  /** Snapshots a running computer and drops its older snapshots; the newest ready one is all a restore needs. */
  async function saveSnapshot(boxId: string, entry: Known): Promise<AgentboxSnapshot> {
    const calls = snapshotCalls;
    if (!calls) throw new Error("snapshots are off");
    let snapshot = await calls.createSnapshot(
      entry.taskId,
      { [MARK]: "1", boat_id: boxId, boat_name: entry.name },
      `fluffybot-snapshot-${randomBytes(12).toString("hex")}`,
    );
    snapshotList = null;
    const deadline = now() + snapshotWaitMs;
    while (snapshot.status === "creating") {
      if (now() >= deadline) throw new Error(`snapshot ${snapshot.id} was still being created after ${Math.round(snapshotWaitMs / 1000)}s`);
      await sleep(pollIntervalMs);
      snapshot = await calls.getSnapshot(snapshot.id);
    }
    if (snapshot.status !== "ready") throw new Error(`snapshot ${snapshot.id} ended ${snapshot.status || "without a status"}`);
    log(`saved ${boxId} as snapshot ${snapshot.id}`);
    const older = (await allSnapshots()).filter((candidate) =>
      candidate.metadata.boat_id === boxId && candidate.id !== snapshot.id && candidate.status !== "deleting");
    for (const stale of older) await removeSnapshot(stale.id, false);
    return snapshot;
  }

  function forgetSnapshots(boxId: string): void {
    if (!snapshotCalls) return;
    chore((async () => {
      const owned = (await allSnapshots()).filter((snapshot) => snapshot.metadata.boat_id === boxId && snapshot.status !== "deleting");
      for (const snapshot of owned) await removeSnapshot(snapshot.id, true);
    })());
  }

  async function pauseComputer(boxId: string, entry: Known): Promise<void> {
    try {
      await client.pause(entry.taskId);
    } catch (error) {
      if (!(error instanceof AgentboxError) || error.status !== 409) throw error;
      // Already pausing or paused counts as stopped, as Boat's stop of an archived sandbox does.
      const sandbox = await fetchTask(boxId, entry);
      const state = sandbox ? boatStateFor(sandboxStatus(sandbox)) : null;
      if (state !== "archived" && state !== "archiving") throw error;
    }
  }

  /** Relaunches a reclaimed computer from its snapshot under the same Boat id. */
  async function restore(boxId: string, snapshot: AgentboxSnapshot): Promise<Known> {
    const inFlight = launching.get(boxId);
    if (inFlight) return inFlight;
    const name = snapshot.metadata.boat_name ?? known.get(boxId)?.name ?? "";
    const job = (async () => {
      const idcName = snapshot.idc ?? options.idc ?? (await agent()).idc ?? undefined;
      const { taskId } = await client.launch(options.agent, {
        idcName,
        snapshotId: snapshot.id,
        timeoutSeconds: options.timeoutSeconds,
        autoPause: options.autoPause,
        secure: options.secure,
        displayName: name,
        metadata: { [MARK]: "1", boat_id: boxId, boat_name: name },
        idempotencyKey: `fluffybot-restore-${boxId}-${randomBytes(6).toString("hex")}`,
      });
      const entry = { taskId, name };
      remember(known, boxId, entry);
      if (options.resumeCommand) remember(needsBoot, boxId, true);
      log(`restored ${boxId} from snapshot ${snapshot.id} as Agentbox task ${taskId}`);
      return entry;
    })().finally(() => launching.delete(boxId));
    launching.set(boxId, job);
    return job;
  }

  /** Snapshots running computers whose lifetime ends within snapshotLeadSeconds, since GMI's own pause at the end of
   * a lifetime takes none. */
  async function sweep(): Promise<void> {
    if (!snapshotCalls) return;
    const seen = new Set<string>();
    for (const mark of MARKS) for (let page = 1; page <= 100; page += 1) {
      const listed = await client.listSandboxes({ metadata: { [mark]: "1" }, status: ["running"], page, pageSize: 100 });
      for (const item of listed.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const identity = adopt(item);
        if (!identity || sleepJobs.has(identity.boxId) || sandboxStatus(item) !== "running") continue;
        const detail = await client.getSandbox(item.id);
        const endAt = typeof detail.end_at === "string" ? detail.end_at : "";
        const endsAt = Date.parse(endAt);
        if (!Number.isFinite(endsAt) || endsAt - now() > snapshotLeadMs || leadSnapshots.get(item.id) === endAt) continue;
        try {
          await saveSnapshot(identity.boxId, { taskId: item.id, name: identity.name });
          remember(leadSnapshots, item.id, endAt);
        } catch (error) {
          log(`snapshot of ${identity.boxId} before its lifetime ends failed: ${message(error)}`);
        }
      }
      if (!listed.items.length || page * listed.page_size >= listed.total) break;
    }
  }

  async function liveBoatIds(): Promise<Set<string>> {
    const live = new Set<string>();
    for (const mark of MARKS) for (let page = 1; page <= 100; page += 1) {
      const listed = await client.listSandboxes({ metadata: { [mark]: "1" }, page, pageSize: 100 });
      for (const item of listed.items) {
        if (boatStateFor(sandboxStatus(item)) !== null) live.add(metadataOf(item).boat_id ?? "");
      }
      if (!listed.items.length || page * listed.page_size >= listed.total) break;
    }
    return live;
  }

  async function runToCompletion(
    taskId: string,
    command: string,
    { maxMs, signal }: { maxMs: number; signal?: AbortSignal },
  ): Promise<CommandResult> {
    const deadline = now() + maxMs;
    const first = await client.execute(taskId, command, { wait: true, waitTimeoutSeconds: SYNC_WAIT_SECONDS, signal });
    let execution = first.execution;
    if (!first.accepted && executionFinished(execution)) return execution;
    const id = executionId(execution);
    if (!id) throw new HttpError(502, "invalid_response", "Agentbox returned an unfinished command without an execution id");
    const cancel = async () => {
      await client.cancelExecution(taskId, id).catch(() => null);
    };
    let delay = pollIntervalMs;
    while (!executionFinished(execution)) {
      if (signal?.aborted) {
        await cancel();
        throw new HttpError(499, "client_closed", "the caller hung up");
      }
      if (now() >= deadline) {
        await cancel();
        return { ...execution, timedOut: true };
      }
      await sleep(Math.min(delay, Math.max(0, deadline - now())));
      delay = Math.min(delay * 1.5, 2_000);
      try {
        execution = await client.getExecution(taskId, id, signal);
      } catch (error) {
        if (signal?.aborted) {
          await cancel();
          throw new HttpError(499, "client_closed", "the caller hung up");
        }
        throw error;
      }
    }
    return execution;
  }

  function exitCodeOf(execution: CommandResult): number | null {
    if (execution.timedOut) return 124;
    if (typeof execution.exit_code === "number") return execution.exit_code;
    const status = String(execution.status ?? "").toLowerCase();
    if (status === "succeeded") return 0;
    if (status === "cancelled") return 130;
    if (status === "failed") return 1;
    return null;
  }

  async function launchedOr404(boxId: string): Promise<Known> {
    if (livePending(boxId)) throw new HttpError(409, "not_started", "the cloud computer has not been named and started yet");
    const entry = await resolve(boxId);
    if (!entry) throw new HttpError(404, "not_found", "sandbox not found");
    return entry;
  }

  async function runningTask(boxId: string): Promise<{ entry: Known; sandbox: AgentboxSandbox }> {
    const entry = await launchedOr404(boxId);
    const sandbox = await fetchTask(boxId, entry);
    if (!sandbox) throw new HttpError(404, "not_found", "sandbox not found");
    const state = boatStateFor(sandboxStatus(sandbox));
    if (state !== "ready") throw new HttpError(409, "sandbox_not_running", `the cloud computer is ${state}`);
    return { entry, sandbox };
  }

  /** The open channel to a computer that is up and done booting, or null. Reading it costs no Agentbox call. */
  function channelFor(boxId: string, taskId: string): AgentChannel | null {
    if (needsBoot.has(boxId) || sleepJobs.has(boxId)) return null;
    const channel = channels.get(taskId);
    if (channel?.alive) return channel;
    if (channel) channels.delete(taskId);
    return null;
  }

  /** Starts opening a channel to a running computer in the background; commands use the data-plane API meanwhile. */
  function warmChannel(boxId: string, taskId: string): void {
    const calls = shellCalls;
    if (!calls || channels.get(taskId)?.alive || channelJobs.has(taskId) || (channelRetryAt.get(taskId) ?? 0) > now()) return;
    if (needsBoot.has(boxId) || sleepJobs.has(boxId)) return;
    const started = now();
    const job = (async () => {
      try {
        // A fresh session, so a helper an earlier adapter left running never answers this one.
        await calls.closeShell(taskId).catch(() => {});
        await client.uploadFile(taskId, AGENTD_PATH, Buffer.from(AGENTD_SOURCE));
        const { url, token } = await calls.openShell(taskId);
        let channel: AgentChannel | null = null;
        channel = await openAgentChannel({
          connect: shellConnect(url, token),
          launchCommand: `stty -echo; exec node ${AGENTD_PATH}`,
          onLost: () => {
            if (channels.get(taskId) === channel) channels.delete(taskId);
          },
        });
        channels.set(taskId, channel);
        channelRetryAt.delete(taskId);
        log(`command channel to ${boxId} open in ${now() - started}ms`);
        if (options.warmCommand) {
          channel.exec(options.warmCommand, { maxMs: 120_000 })
            .then((result) => {
              if (result.exitCode !== 0) log(`warm command on ${boxId} exited ${result.exitCode ?? "?"}`);
            })
            .catch((error) => log(`warm command on ${boxId} failed: ${message(error)}`));
        }
      } catch (error) {
        remember(channelRetryAt, taskId, now() + CHANNEL_RETRY_MS);
        log(`command channel to ${boxId} unavailable, using the data-plane API: ${message(error)}`);
      }
    })().finally(() => channelJobs.delete(taskId));
    channelJobs.set(taskId, job);
    chore(job);
  }

  function dropChannel(taskId: string): void {
    channels.get(taskId)?.close();
    channels.delete(taskId);
    channelRetryAt.delete(taskId);
  }

  /** A small file through the channel, or null when it should come over HTTP instead. */
  async function channelRead(channel: AgentChannel, path: string): Promise<Buffer | null> {
    try {
      const result = await channel.read(path, { maxBytes: Math.min(maxFileBytes, CHANNEL_READ_MAX_BYTES) });
      if (result.ok) return result.data;
      if (result.code === "not_found") throw new HttpError(404, "not_found", "file not found");
      return null;
    } catch (error) {
      if (error instanceof ChannelLost) return null;
      throw error;
    }
  }

  // ---- routes ----

  /** Computers marked only under an earlier name: none is launched any more, so they are few and listed whole. */
  async function legacyMarked(): Promise<AgentboxSandbox[]> {
    const items: AgentboxSandbox[] = [];
    const seen = new Set<string>();
    for (const mark of MARKS.slice(1)) for (let page = 1; page <= 100; page += 1) {
      const listed = await client.listSandboxes({ metadata: { [mark]: "1" }, page, pageSize: 100 });
      for (const item of listed.items) {
        if (metadataOf(item)[MARK] === "1" || seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
      if (!listed.items.length || page * listed.page_size >= listed.total) break;
    }
    return items;
  }

  async function listRoute(url: URL, res: ServerResponse) {
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 50));
    const cursor = url.searchParams.get("cursor");
    const page = cursor ? Number(cursor) : 1;
    if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new HttpError(400, "invalid_cursor", "invalid cursor");
    const listed = await client.listSandboxes({ metadata: { [MARK]: "1" }, page, pageSize: limit });
    const more = listed.items.length > 0 && page * listed.page_size < listed.total;
    const items = more ? listed.items : [...listed.items, ...(await legacyMarked())];
    const sandboxes = [];
    for (const sandbox of items) {
      const identity = adopt(sandbox);
      if (!identity) continue;
      if (boatStateFor(sandboxStatus(sandbox)) === null) continue;
      sandboxes.push(boatSandbox(identity.boxId, identity.name, sandbox));
    }
    if (!more && snapshotCalls) {
      const live = page === 1
        ? new Set(items.filter((item) => boatStateFor(sandboxStatus(item)) !== null).map((item) => metadataOf(item).boat_id ?? ""))
        : await liveBoatIds();
      const listedIds = new Set<string>();
      for (const snapshot of await allSnapshots()) {
        const boxId = snapshot.metadata.boat_id;
        if (snapshot.status !== "ready" || live.has(boxId) || listedIds.has(boxId) || deleted.has(boxId)) continue;
        listedIds.add(boxId);
        sandboxes.push(sleepingFromSnapshot(boxId, snapshot));
      }
    }
    send(res, 200, { ok: true, type: "sandbox.list", sandboxes, pageInfo: { nextCursor: more ? String(page + 1) : null } });
  }

  async function createRoute(req: IncomingMessage, res: ServerResponse) {
    await readJson(req);
    const rawKey = req.headers["idempotency-key"];
    const key = typeof rawKey === "string" && rawKey.length <= 255 ? rawKey : null;
    if (key) {
      const previous = idempotency.get(key);
      if (previous && now() - previous.at < 24 * 60 * 60_000) {
        const boxId = previous.boxId;
        if (livePending(boxId)) return send(res, 202, { ok: true, type: "sandbox.created", sandbox: { id: boxId, state: "provisioning" } });
        const entry = await resolve(boxId);
        const sandbox = entry ? await fetchTask(boxId, entry) : null;
        if (entry && sandbox) return send(res, 200, { ok: true, type: "sandbox.created", sandbox: boatSandbox(boxId, entry.name, sandbox) });
        idempotency.delete(key);
      }
    }
    let boxId = newBoatId();
    while (pending.has(boxId) || known.has(boxId) || deleted.has(boxId)) boxId = newBoatId();
    remember(pending, boxId, { boxId, createdAt: now() });
    if (key) remember(idempotency, key, { boxId, at: now() });
    send(res, 202, { ok: true, type: "sandbox.created", sandbox: { id: boxId, state: "provisioning" } });
  }

  async function getRoute(boxId: string, res: ServerResponse) {
    if (livePending(boxId)) return send(res, 200, { ok: true, sandbox: { id: boxId, state: "provisioning" } });
    const entry = await resolve(boxId);
    const sandbox = entry ? await fetchTask(boxId, entry) : null;
    if (!entry || !sandbox) {
      const snapshot = await restorable(boxId);
      if (snapshot) return send(res, 200, { ok: true, sandbox: sleepingFromSnapshot(boxId, snapshot) });
      return sendError(res, 404, "not_found", "sandbox not found");
    }
    const view = boatSandbox(boxId, entry.name, sandbox);
    if (view.state === "ready") warmChannel(boxId, entry.taskId);
    send(res, 200, { ok: true, sandbox: view });
  }

  async function renameRoute(boxId: string, req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    const name = body.name;
    if (!validName(name)) throw new HttpError(400, "invalid_name", "name must be 1-100 characters without line breaks");
    if (livePending(boxId)) {
      let job = launching.get(boxId);
      if (!job) {
        job = launch(boxId, name).finally(() => {
          launching.delete(boxId);
          pending.delete(boxId);
        });
        launching.set(boxId, job);
      }
      const entry = await job;
      if (entry.name !== name) throw new HttpError(409, "rename_unsupported", "this cloud computer already has another name");
      return send(res, 200, { ok: true, sandbox: { id: boxId, name, state: "provisioning" } });
    }
    const entry = await resolve(boxId);
    if (!entry) throw new HttpError(404, "not_found", "sandbox not found");
    if (entry.name !== name) {
      if (!client.updateMetadata) {
        // Agentbox v1 metadata is fixed at launch, so only the launch name can stand.
        throw new HttpError(409, "rename_unsupported", "Agentbox sandboxes cannot be renamed after launch");
      }
      await client.updateMetadata(entry.taskId, { [MARK]: "1", boat_id: boxId, boat_name: name });
      entry.name = name;
      remember(known, boxId, entry);
    }
    send(res, 200, { ok: true, sandbox: { id: boxId, name } });
  }

  async function stopRoute(boxId: string, res: ServerResponse) {
    if (snapshotCalls && !livePending(boxId)) return stopWithSnapshot(boxId, res);
    const entry = await launchedOr404(boxId);
    needsBoot.delete(boxId);
    dropChannel(entry.taskId);
    await pauseComputer(boxId, entry);
    send(res, 200, { ok: true, sandbox: { id: boxId, name: entry.name, state: "archiving" } });
  }

  /** Answers at once; the snapshot and the pause after it run in the background while the computer reads archiving. */
  async function stopWithSnapshot(boxId: string, res: ServerResponse) {
    const entry = await resolve(boxId);
    const sandbox = entry ? await fetchTask(boxId, entry) : null;
    if (!entry || !sandbox) {
      const snapshot = await restorable(boxId);
      if (!snapshot) throw new HttpError(404, "not_found", "sandbox not found");
      return send(res, 200, { ok: true, sandbox: sleepingFromSnapshot(boxId, snapshot) });
    }
    needsBoot.delete(boxId);
    dropChannel(entry.taskId);
    if (!sleepJobs.has(boxId)) {
      if (sandboxStatus(sandbox) === "running") {
        const job = (async () => {
          try {
            await saveSnapshot(boxId, entry);
          } catch (error) {
            log(`snapshot of ${boxId} failed, sleeping without one: ${message(error)}`);
          }
          await pauseComputer(boxId, entry);
        })()
          .catch((error) => log(`sleeping ${boxId} failed: ${message(error)}`))
          .finally(() => sleepJobs.delete(boxId));
        sleepJobs.set(boxId, job);
      } else {
        await pauseComputer(boxId, entry);
      }
    }
    send(res, 200, { ok: true, sandbox: { id: boxId, name: entry.name, state: "archiving" } });
  }

  async function resumeRoute(boxId: string, res: ServerResponse) {
    if (snapshotCalls) {
      if (sleepJobs.has(boxId)) throw new HttpError(409, "sandbox_sleeping", "the cloud computer is still going to sleep");
      if (!livePending(boxId)) {
        const current = await resolve(boxId);
        const sandbox = current ? await fetchTask(boxId, current) : null;
        if (!sandbox) {
          const snapshot = await restorable(boxId);
          if (!snapshot) throw new HttpError(404, "not_found", "sandbox not found");
          const restored = await restore(boxId, snapshot);
          return send(res, 200, { ok: true, sandbox: { id: boxId, name: restored.name, state: "provisioning" } });
        }
      }
    }
    const entry = await launchedOr404(boxId);
    dropChannel(entry.taskId);
    await client.resume(entry.taskId, options.timeoutSeconds);
    if (options.resumeCommand) remember(needsBoot, boxId, true);
    send(res, 200, { ok: true, sandbox: { id: boxId, name: entry.name, state: "provisioning" } });
  }

  async function deleteRoute(boxId: string, req: IncomingMessage, res: ServerResponse) {
    if (req.headers["x-ascii-confirm-delete"] !== boxId) {
      throw new HttpError(400, "confirmation_required", "X-Ascii-Confirm-Delete must repeat the sandbox id");
    }
    const finish = () => {
      const operation: DeletionOperation = {
        id: `bdop_${randomBytes(16).toString("hex")}`,
        kind: "sandbox",
        targetId: boxId,
        status: "completed",
        stage: "completed",
        createdAt: new Date(now()).toISOString(),
      };
      remember(operations, operation.id, operation);
      remember(deleted, boxId, true);
      known.delete(boxId);
      pending.delete(boxId);
      needsBoot.delete(boxId);
      forgetSnapshots(boxId);
      send(res, 202, { ok: true, type: "sandbox.deleting", operation });
    };
    const onlySnapshots = async () => Boolean(snapshotCalls && (await allSnapshots()).some((snapshot) => snapshot.metadata.boat_id === boxId));
    if (livePending(boxId) && !launching.has(boxId)) return finish();
    const entry = await resolve(boxId);
    if (!entry) return (await onlySnapshots()) ? finish() : sendError(res, 404, "not_found", "sandbox not found");
    dropChannel(entry.taskId);
    try {
      await client.deleteSandbox(entry.taskId);
    } catch (error) {
      if (error instanceof AgentboxError && (error.status === 404 || error.status === 410)) {
        if (await onlySnapshots()) return finish();
        remember(deleted, boxId, true);
        known.delete(boxId);
        return sendError(res, 404, "not_found", "sandbox not found");
      }
      throw error;
    }
    log(`deleted ${boxId} (Agentbox task ${entry.taskId})`);
    finish();
  }

  function operationRoute(operationId: string, res: ServerResponse) {
    const operation = operations.get(operationId);
    if (!operation) return sendError(res, 404, "not_found", "deletion operation not found");
    send(res, 200, { ok: true, type: "deletion.operation", operation });
  }

  async function commandRoute(boxId: string, req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    const command = body.command;
    if (typeof command !== "string" || !command.trim() || command.length > MAX_COMMAND_LENGTH) {
      throw new HttpError(400, "invalid_command", "command must be a non-empty string");
    }
    // The server's own timeout is client-side: when it hangs up, the execution is cancelled.
    const hangup = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) hangup.abort();
    });
    const known = await launchedOr404(boxId);
    const channel = channelFor(boxId, known.taskId);
    let execution: CommandResult | null = null;
    if (channel) {
      try {
        const result = await channel.exec(command, { maxMs: commandMaxMs, signal: hangup.signal });
        execution = {
          status: result.timedOut ? "timed_out" : result.exitCode === 0 ? "succeeded" : "failed",
          exit_code: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          stdout_truncated: result.stdoutTruncated,
          stderr_truncated: result.stderrTruncated,
          timedOut: result.timedOut,
        };
      } catch (error) {
        if (hangup.signal.aborted) throw new HttpError(499, "client_closed", "the caller hung up");
        if (!(error instanceof ChannelLost)) throw error;
        if (error.sent) throw new HttpError(502, "channel_lost", "the connection to the cloud computer dropped mid-command; it may have run");
      }
    }
    if (!execution) {
      const { entry } = await runningTask(boxId);
      warmChannel(boxId, entry.taskId);
      execution = await runToCompletion(entry.taskId, command, { maxMs: commandMaxMs, signal: hangup.signal });
    }    const stderr = typeof execution.stderr === "string" ? execution.stderr : "";
    send(res, 200, {
      ok: true,
      type: "command.result",
      status: execution.timedOut ? "timed_out" : (execution.status ?? null),
      exitCode: exitCodeOf(execution),
      stdout: typeof execution.stdout === "string" ? execution.stdout : "",
      stderr: execution.timedOut ? `${stderr}${stderr && !stderr.endsWith("\n") ? "\n" : ""}command timed out after ${Math.round(commandMaxMs / 1000)}s` : stderr,
      stdoutTruncated: execution.stdout_truncated === true,
      stderrTruncated: execution.stderr_truncated === true,
    });
  }

  async function desktopRoute(boxId: string, res: ServerResponse) {
    const entry = await launchedOr404(boxId);
    const sandbox = await fetchTask(boxId, entry);
    if (!sandbox) return sendError(res, 404, "not_found", "sandbox not found");
    const view = boatSandbox(boxId, entry.name, sandbox);
    if (view.state === "archived" || view.state === "archiving") {
      return sendError(res, 409, "sandbox_sleeping", "the cloud computer is asleep — wake it first");
    }
    if (view.state === "error") return sendError(res, 409, "sandbox_error", "the cloud computer failed");
    const url = view.state === "ready" ? desktopUrlFor(boxId, sandbox) : null;
    if (!url) return send(res, 200, { ok: true, provisioning: true });
    send(res, 200, { ok: true, desktopUrl: url, vnc: true });
  }

  function pathParam(url: URL): string {
    const path = url.searchParams.get("path") ?? "";
    try {
      validateSandboxPath(path);
    } catch {
      throw new HttpError(400, "invalid_path", "path must be absolute without . or .. segments");
    }
    return path;
  }

  async function downloadSmallFirst(boxId: string, path: string): Promise<Buffer> {
    const known = await launchedOr404(boxId);
    const channel = channelFor(boxId, known.taskId);
    const viaChannel = channel ? await channelRead(channel, path) : null;
    if (viaChannel) return viaChannel;
    const { entry } = await runningTask(boxId);
    warmChannel(boxId, entry.taskId);
    return client.downloadFile(entry.taskId, path, { maxBytes: maxFileBytes });
  }

  async function artifactRoute(boxId: string, url: URL, res: ServerResponse) {
    const path = pathParam(url);
    const bytes = await downloadSmallFirst(boxId, path);
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length, "cache-control": "no-store" });
    res.end(bytes);
  }

  async function readFileRoute(boxId: string, url: URL, res: ServerResponse) {
    const path = pathParam(url);
    const encoding = url.searchParams.get("encoding") === "base64" ? "base64" : "utf8";
    const bytes = await downloadSmallFirst(boxId, path);
    send(res, 200, { ok: true, path, encoding, size: bytes.length, content: bytes.toString(encoding) });
  }

  async function writeFileRoute(boxId: string, url: URL, req: IncomingMessage, res: ServerResponse) {
    const path = pathParam(url);
    const body = await readJson(req, MAX_UPLOAD_JSON_BYTES);
    if (typeof body.content !== "string") throw new HttpError(400, "invalid_content", "content must be a string");
    const bytes = Buffer.from(body.content, body.encoding === "base64" ? "base64" : "utf8");
    if (bytes.length > maxFileBytes) throw new HttpError(413, "payload_too_large", "file is too large");
    const { entry } = await runningTask(boxId);
    await client.uploadFile(entry.taskId, path, bytes);
    send(res, 200, { ok: true, path, size: bytes.length });
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? "GET";
    // The server's tests and Boat itself use a base ending in /api/v1; accept both.
    const path = url.pathname.replace(/^\/api\/v1(?=\/)/, "").replace(/\/+$/, "") || "/";

    if (path === "/sandboxes") {
      if (method === "GET") return listRoute(url, res);
      if (method === "POST") return createRoute(req, res);
      throw new HttpError(405, "method_not_allowed", "method not allowed");
    }
    const operation = /^\/deletion-operations\/([^/]+)$/.exec(path);
    if (operation) {
      if (method !== "GET") throw new HttpError(405, "method_not_allowed", "method not allowed");
      if (!OPERATION_ID.test(operation[1])) throw new HttpError(404, "not_found", "deletion operation not found");
      return operationRoute(operation[1], res);
    }
    const match = /^\/sandboxes\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
    if (!match) throw new HttpError(404, "not_found", "not found");
    const [, boxId, action] = match;
    if (!BOAT_ID.test(boxId)) throw new HttpError(404, "not_found", "sandbox not found");
    const key = `${method} ${action ?? ""}`;
    switch (key) {
      case "GET ":
        return getRoute(boxId, res);
      case "PATCH ":
        return renameRoute(boxId, req, res);
      case "DELETE ":
        return deleteRoute(boxId, req, res);
      case "POST stop":
        return stopRoute(boxId, res);
      case "POST resume":
        return resumeRoute(boxId, res);
      case "POST commands":
        return commandRoute(boxId, req, res);
      case "POST desktop":
        return desktopRoute(boxId, res);
      case "GET artifacts":
        return artifactRoute(boxId, url, res);
      case "GET files":
        return readFileRoute(boxId, url, res);
      case "PUT files":
        return writeFileRoute(boxId, url, req, res);
      default:
        throw new HttpError(action && ["stop", "resume", "commands", "desktop", "artifacts", "files"].includes(action) ? 405 : 404,
          "not_found", "not found");
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = now();
    const url = new URL(req.url ?? "/", "http://adapter.local");
    res.on("finish", () => log(`${req.method} ${url.pathname} -> ${res.statusCode} ${now() - started}ms`));
    if (!tokenMatches(options.token, req.headers.authorization)) {
      req.resume();
      return sendError(res, 401, "unauthorized", "invalid or missing adapter token");
    }
    try {
      await route(req, res, url);
    } catch (error) {
      const failure = translate(error);
      if (failure.status === 500) log(`internal error on ${req.method} ${url.pathname}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      req.resume();
      sendError(res, failure.status, failure.code, failure.message);
    }
  }

  return {
    handle,
    /** For tests and diagnostics; never includes secrets. */
    snapshot: () => ({
      pending: [...pending.keys()], known: Object.fromEntries(known), deleted: [...deleted.keys()], booting: [...booting.keys()],
      sleeping: [...sleepJobs.keys()], channels: [...channels.keys()],
    }),
    /** Resolves when every resume command, sleep and snapshot cleanup started so far has finished. */
    settle: async () => {
      await Promise.all([...booting.values(), ...sleepJobs.values(), ...chores]);
    },
    sweep,
    snapshotsOn: snapshotCalls !== null,
    close: () => {
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
      for (const taskId of channels.keys()) dropChannel(taskId);
    },
  };
}

export async function startAdapter(options: AdapterOptions & { host?: string; port?: number }): Promise<{ server: Server; url: string; adapter: ReturnType<typeof createAdapter> }> {
  const adapter = createAdapter(options);
  const server = createServer((req, res) => {
    void adapter.handle(req, res);
  });
  const sweeper = adapter.snapshotsOn
    ? setInterval(() => {
      adapter.sweep().catch((error) => options.log?.(`snapshot sweep failed: ${message(error)}`));
    }, options.sweepIntervalMs ?? 10 * 60_000)
    : null;
  sweeper?.unref();
  server.once("close", () => {
    if (sweeper) clearInterval(sweeper);
    adapter.close();
  });
  // Commands can outlive Node's default request timeout. Idle keep-alive sockets stay open longer than a client keeps
  // them, so the client always closes first and never writes to a socket the adapter is closing (ECONNRESET).
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 8790, options.host ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  const host = (options.host ?? "127.0.0.1").includes(":") ? `[${options.host}]` : (options.host ?? "127.0.0.1");
  return { server, url: `http://${host}:${port}`, adapter };
}
