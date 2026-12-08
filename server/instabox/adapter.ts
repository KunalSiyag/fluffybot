// Speaks the Boat v1 subset server/boat.ts uses (docs/fluffybot/boat-contract.md) and runs each bot's computer as an
// instabox machine (docs/fluffybot/instabox.md), so the server needs only FLUFFYBOT_BOAT_API pointed here.
//
// Identity lives in instabox: every machine carries metadata {fluffybot:"1", boat_id, boat_name}, so a restarted adapter
// finds a computer again with a metadata-filtered list. As with the Agentbox adapter, the machine is created only once
// the server names the computer (the PATCH right after Boat's create), so a create the server abandons costs nothing.
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { BOAT_ID, MARK, completedDeletion, isMarked, metadataOf, newBoatId, remember, validName } from "../agentbox/adapter-boat.ts";
import { HttpError, readJson, send, sendError, translate as translateBoat } from "../agentbox/adapter-http.ts";
import type { DeletionOperation, Pending } from "../agentbox/adapter-options.ts";
import { boatHandler, listenBoat } from "../agentbox/adapter-serve.ts";
import { validateSandboxPath } from "../agentbox/client.ts";
import { EXEC_MAX_SECONDS, InstaboxError, type InstaboxClient, type InstaboxMachine } from "./client.ts";

const MAX_COMMAND_LENGTH = 64 * 1024;
const MAX_UPLOAD_JSON_BYTES = 96 * 1024 * 1024;
const DESKTOP_INSTALL_WAIT_MS = 3 * 60_000;
/** Marks a machine whose setup command has not finished, so a restarted adapter still runs it. */
const SETUP_PENDING = "boat_setup";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface InstaboxAdapterOptions {
  client: Pick<InstaboxClient,
    "listMachines" | "getMachine" | "createMachine" | "updateMachine" | "deleteMachine" | "lifecycle" | "exec"
    | "readFile" | "writeFile" | "desktop" | "desktopLink">;
  /** Shared secret the server sends as its Boat token. */
  token: string;
  /** instabox template; unset means instabox's default, agent-browser (the only desktop template on the free plan). */
  templateId?: string;
  /** A snapshot of a prepared computer to start each new one from, instead of the template. */
  snapshotId?: string;
  vcpus?: number;
  memMiB?: number;
  autoSuspendAfterSeconds?: number;
  /** The X display commands run against; agent-browser's desktop is :1. */
  display?: string;
  /** Run once on each new computer, before it reports ready. */
  setupCommand?: string;
  /** Desktop links drop the viewer's input; off by default so the owner can take control. */
  desktopViewOnly?: boolean;
  /** How long a desktop link opens the desktop; a session opened before then stays open. */
  desktopTtlSeconds?: number;
  /** Upper bound for one command; instabox's own limit is 600 s. */
  commandMaxSeconds?: number;
  pollIntervalMs?: number;
  pendingTtlMs?: number;
  maxFileBytes?: number;
  log?: (line: string) => void;
  now?: () => number;
}

interface Known {
  machineId: string;
  name: string;
}

/** instabox machine → Boat state; null means the computer is gone (Boat would answer 404). */
export function boatStateForMachine(machine: Pick<InstaboxMachine, "state" | "runtime">): string | null {
  switch (machine.state) {
    case "running":
      return machine.runtime?.ready === false || machine.runtime?.hostUnreachable === true ? "provisioning" : "ready";
    case "suspending":
    case "stopping":
      return "archiving";
    case "suspended":
    case "stopped":
      return "archived";
    case "error":
      return "error";
    case "deleting":
    case "deleted":
      return null;
    default:
      return "provisioning";
  }
}

/** instabox's names allow lowercase letters, digits and `-`; Boat ids are `bx_` and lowercase letters and digits. */
export const machineNameFor = (boxId: string) => `${MARK}-${boxId.slice(3)}`;

const PLAN_LIMITS = new Set([
  "quota_exceeded", "credit_exhausted", "spend_limit_reached", "spec_not_allowed", "template_not_allowed", "template_limit",
  "template_job_only", "subscription_required", "payment_method_required", "early_allowance_ended", "minimum_lease_required",
]);

/** instabox failures in Boat's vocabulary. The adapter's own key being refused is a server fault, not the person's token. */
export function translate(error: unknown): HttpError {
  if (!(error instanceof InstaboxError)) return translateBoat(error);
  const code = /^[a-z0-9_]{1,64}$/.test(error.code) ? error.code : "instabox_error";
  const text = `instabox: ${error.message}`;
  if (error.status === 0) return new HttpError(502, "instabox_unreachable", "instabox could not be reached");
  if (PLAN_LIMITS.has(code)) return new HttpError(402, code, text);
  if (code === "machine_cooldown" || code === "rate_limited" || code === "concurrency_limit" || error.status === 429) return new HttpError(429, code, text);
  if (error.status === 401 || error.status === 403) {
    return new HttpError(502, "instabox_auth", code === "missing_scope"
      ? `instabox: the adapter's INSTABOX_API_KEY lacks a scope (${error.message})`
      : "instabox rejected the adapter's INSTABOX_API_KEY");
  }
  if (code === "machine_not_running") return new HttpError(409, "sandbox_not_running", text);
  if (error.status >= 500) return new HttpError(error.status === 503 ? 503 : 502, code, text);
  if ([400, 404, 409, 410, 413].includes(error.status)) return new HttpError(error.status, code, text);
  return new HttpError(502, code, text);
}

const gone = (error: unknown) => error instanceof InstaboxError && (error.status === 404 || error.status === 410);

export function createInstaboxAdapter(options: InstaboxAdapterOptions) {
  const client = options.client;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  const pendingTtlMs = options.pendingTtlMs ?? 10 * 60_000;
  const maxFileBytes = options.maxFileBytes ?? 64 * 1024 * 1024;
  const commandMaxSeconds = Math.min(EXEC_MAX_SECONDS, options.commandMaxSeconds ?? EXEC_MAX_SECONDS);
  const envs = { DISPLAY: options.display ?? ":1" };
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const pending = new Map<string, Pending>();
  const known = new Map<string, Known>();
  const deleted = new Map<string, true>();
  const idempotency = new Map<string, { boxId: string; at: number }>();
  const operations = new Map<string, DeletionOperation>();
  const launching = new Map<string, Promise<Known>>();
  /** Computers that start their desktop (and, when new, run the setup command) before they read ready. */
  const needsPrep = new Map<string, true>();
  const setupPending = new Map<string, true>();
  const preparing = new Map<string, Promise<void>>();

  function livePending(boxId: string): Pending | null {
    const entry = pending.get(boxId);
    if (!entry) return null;
    if (now() - entry.createdAt > pendingTtlMs) {
      pending.delete(boxId);
      return null;
    }
    return entry;
  }

  const marks = (boxId: string, name: string, setup = false): Record<string, string> =>
    ({ [MARK]: "1", boat_id: boxId, boat_name: name, ...(setup ? { [SETUP_PENDING]: "1" } : {}) });

  function adopt(machine: InstaboxMachine): { boxId: string; name: string } | null {
    const metadata = metadataOf(machine);
    if (!isMarked(metadata) || !BOAT_ID.test(metadata.boat_id ?? "")) return null;
    const boxId = metadata.boat_id;
    if (deleted.has(boxId)) return null;
    const name = metadata.boat_name ?? "";
    if (!known.has(boxId) && metadata[SETUP_PENDING] === "1" && options.setupCommand) {
      remember(setupPending, boxId, true);
      remember(needsPrep, boxId, true);
    }
    remember(known, boxId, { machineId: machine.id, name });
    return { boxId, name };
  }

  async function resolve(boxId: string): Promise<Known | null> {
    if (deleted.has(boxId)) return null;
    const cached = known.get(boxId);
    if (cached) return cached;
    const inFlight = launching.get(boxId);
    if (inFlight) return inFlight.catch(() => null);
    const { machines } = await client.listMachines({ metadata: { [MARK]: "1", boat_id: boxId }, limit: 5 });
    for (const machine of machines) {
      if (adopt(machine)?.boxId === boxId) return known.get(boxId) ?? null;
    }
    return null;
  }

  async function fetchMachine(boxId: string, entry: Known): Promise<InstaboxMachine | null> {
    try {
      const machine = await client.getMachine(entry.machineId);
      return boatStateForMachine(machine) === null ? null : machine;
    } catch (error) {
      if (gone(error)) {
        known.delete(boxId);
        return null;
      }
      throw error;
    }
  }

  async function launchedOr404(boxId: string): Promise<Known> {
    if (livePending(boxId)) throw new HttpError(409, "not_started", "the cloud computer has not been named and started yet");
    const entry = await resolve(boxId);
    if (!entry) throw new HttpError(404, "not_found", "sandbox not found");
    return entry;
  }

  async function startDesktop(machineId: string): Promise<boolean> {
    let state = await client.desktop(machineId, "start");
    if (state.running) return true;
    if (state.installed) return false;
    if (!state.installing) await client.desktop(machineId, "install");
    const deadline = now() + DESKTOP_INSTALL_WAIT_MS;
    while (now() < deadline) {
      await sleep(pollIntervalMs);
      state = await client.desktop(machineId, "status");
      if (state.installed || state.failed) break;
    }
    if (!state.installed) return false;
    return (await client.desktop(machineId, "start")).running;
  }

  function prepare(boxId: string, entry: Known): void {
    if (preparing.has(boxId)) return;
    const started = now();
    const job = (async () => {
      try {
        if (!(await startDesktop(entry.machineId))) log(`the desktop of ${boxId} did not start`);
      } catch (error) {
        log(`starting the desktop of ${boxId} failed: ${message(error)}`);
      }
      if (setupPending.has(boxId) && options.setupCommand) {
        try {
          const result = await client.exec(entry.machineId, { cmd: options.setupCommand, envs, timeoutSeconds: EXEC_MAX_SECONDS });
          log(`setup command on ${boxId} exited ${result.exitCode}${result.timedOut ? " (timed out)" : ""}`);
          await client.updateMachine(entry.machineId, { metadata: marks(boxId, known.get(boxId)?.name ?? entry.name) });
        } catch (error) {
          log(`setup command on ${boxId} failed: ${message(error)}`);
        }
        setupPending.delete(boxId);
      }
    })().finally(() => {
      needsPrep.delete(boxId);
      preparing.delete(boxId);
      log(`preparing ${boxId} took ${now() - started}ms`);
    });
    preparing.set(boxId, job);
  }

  /** Boat's view of one machine; a computer stays "provisioning" until its desktop (and setup) is ready. */
  function boatSandbox(boxId: string, entry: Known, machine: InstaboxMachine) {
    let state = boatStateForMachine(machine) ?? "error";
    if (state === "ready" && needsPrep.has(boxId)) {
      prepare(boxId, entry);
      state = "provisioning";
    }
    return { id: boxId, name: entry.name, state, desktopAvailable: state === "ready" };
  }

  async function launch(boxId: string, name: string): Promise<Known> {
    const setup = Boolean(options.setupCommand);
    const operation = await client.createMachine({
      name: machineNameFor(boxId),
      metadata: marks(boxId, name, setup),
      ...(options.snapshotId ? { snapshotId: options.snapshotId } : options.templateId ? { templateId: options.templateId } : {}),
      ...(options.vcpus && options.memMiB ? { vcpus: options.vcpus, memMiB: options.memMiB } : {}),
      ...(options.autoSuspendAfterSeconds !== undefined ? { autoSuspendAfterSeconds: options.autoSuspendAfterSeconds } : {}),
      vault: false,
      secrets: [],
    }, `fluffybot-create-${boxId}`);
    if (!operation.machineId) throw new HttpError(502, "invalid_response", "instabox accepted the create without naming the machine");
    const entry = { machineId: operation.machineId, name };
    remember(known, boxId, entry);
    remember(needsPrep, boxId, true);
    if (setup) remember(setupPending, boxId, true);
    log(`created ${boxId} as instabox machine ${operation.machineId}`);
    return entry;
  }

  async function listRoute(url: URL, res: ServerResponse) {
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 50));
    const cursor = url.searchParams.get("cursor") || undefined;
    if (cursor && cursor.length > 4096) throw new HttpError(400, "invalid_cursor", "invalid cursor");
    const listed = await client.listMachines({ metadata: { [MARK]: "1" }, cursor, limit });
    const sandboxes = [];
    for (const machine of listed.machines) {
      const identity = adopt(machine);
      if (!identity || boatStateForMachine(machine) === null) continue;
      sandboxes.push(boatSandbox(identity.boxId, known.get(identity.boxId)!, machine));
    }
    send(res, 200, { ok: true, type: "sandbox.list", sandboxes, pageInfo: { nextCursor: listed.nextCursor } });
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
        const machine = entry ? await fetchMachine(boxId, entry) : null;
        if (entry && machine) return send(res, 200, { ok: true, type: "sandbox.created", sandbox: boatSandbox(boxId, entry, machine) });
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
    const machine = entry ? await fetchMachine(boxId, entry) : null;
    if (!entry || !machine) return sendError(res, 404, "not_found", "sandbox not found");
    send(res, 200, { ok: true, sandbox: boatSandbox(boxId, entry, machine) });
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
      await client.updateMachine(entry.machineId, { metadata: marks(boxId, name, setupPending.has(boxId)) });
      entry.name = name;
      remember(known, boxId, entry);
    }
    send(res, 200, { ok: true, sandbox: { id: boxId, name } });
  }

  async function stopRoute(boxId: string, res: ServerResponse) {
    const entry = await launchedOr404(boxId);
    const machine = await fetchMachine(boxId, entry);
    if (!machine) throw new HttpError(404, "not_found", "sandbox not found");
    const state = boatStateForMachine(machine);
    // Already pausing or paused counts as stopped, as Boat's stop of an archived sandbox does.
    if (state !== "archived" && state !== "archiving") await client.lifecycle(entry.machineId, "suspend");
    send(res, 200, { ok: true, sandbox: { id: boxId, name: entry.name, state: "archiving" } });
  }

  async function resumeRoute(boxId: string, res: ServerResponse) {
    const entry = await launchedOr404(boxId);
    const machine = await fetchMachine(boxId, entry);
    if (!machine) throw new HttpError(404, "not_found", "sandbox not found");
    if (machine.state === "suspending" || machine.state === "stopping") {
      throw new HttpError(409, "sandbox_sleeping", "the cloud computer is still going to sleep");
    }
    if (machine.state === "suspended" || machine.state === "stopped") {
      await client.lifecycle(entry.machineId, machine.state === "suspended" ? "resume" : "start");
      remember(needsPrep, boxId, true);
    }
    send(res, 200, { ok: true, sandbox: { id: boxId, name: entry.name, state: "provisioning" } });
  }

  async function deleteRoute(boxId: string, req: IncomingMessage, res: ServerResponse) {
    if (req.headers["x-ascii-confirm-delete"] !== boxId) {
      throw new HttpError(400, "confirmation_required", "X-Ascii-Confirm-Delete must repeat the sandbox id");
    }
    const finish = () => {
      const operation = completedDeletion(boxId, now());
      remember(operations, operation.id, operation);
      remember(deleted, boxId, true);
      for (const map of [known, pending, needsPrep, setupPending]) map.delete(boxId);
      send(res, 202, { ok: true, type: "sandbox.deleting", operation });
    };
    if (livePending(boxId) && !launching.has(boxId)) return finish();
    const entry = await resolve(boxId);
    if (!entry) return sendError(res, 404, "not_found", "sandbox not found");
    try {
      await client.deleteMachine(entry.machineId);
    } catch (error) {
      if (!gone(error)) throw error;
      remember(deleted, boxId, true);
      known.delete(boxId);
      return sendError(res, 404, "not_found", "sandbox not found");
    }
    log(`deleted ${boxId} (instabox machine ${entry.machineId})`);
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
    // The server's own timeout is client-side: when it hangs up, the exec request is dropped.
    const hangup = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) hangup.abort();
    });
    const entry = await launchedOr404(boxId);
    let result;
    try {
      result = await client.exec(entry.machineId, { cmd: command, envs, timeoutSeconds: commandMaxSeconds }, hangup.signal);
    } catch (error) {
      if (hangup.signal.aborted) throw new HttpError(499, "client_closed", "the caller hung up");
      throw error;
    }
    const stderr = typeof result.stderr === "string" ? result.stderr : "";
    send(res, 200, {
      ok: true,
      type: "command.result",
      status: result.timedOut ? "timed_out" : result.exitCode === 0 ? "succeeded" : "failed",
      exitCode: result.timedOut ? 124 : result.exitCode,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: result.timedOut ? `${stderr}${stderr && !stderr.endsWith("\n") ? "\n" : ""}command timed out after ${commandMaxSeconds}s` : stderr,
      stdoutTruncated: result.truncated === true,
      stderrTruncated: result.truncated === true,
    });
  }

  async function desktopRoute(boxId: string, res: ServerResponse) {
    const entry = await launchedOr404(boxId);
    const machine = await fetchMachine(boxId, entry);
    if (!machine) return sendError(res, 404, "not_found", "sandbox not found");
    const view = boatSandbox(boxId, entry, machine);
    if (view.state === "archived" || view.state === "archiving") {
      return sendError(res, 409, "sandbox_sleeping", "the cloud computer is asleep — wake it first");
    }
    if (view.state === "error") return sendError(res, 409, "sandbox_error", "the cloud computer failed");
    if (view.state !== "ready") return send(res, 200, { ok: true, provisioning: true });
    const desktop = await client.desktop(entry.machineId, "start");
    if (!desktop.running) {
      if (!desktop.installed && !desktop.installing) await client.desktop(entry.machineId, "install");
      return send(res, 200, { ok: true, provisioning: true });
    }
    const link = await client.desktopLink(entry.machineId, { viewOnly: options.desktopViewOnly ?? false, ttlSeconds: options.desktopTtlSeconds ?? 900 });
    send(res, 200, { ok: true, desktopUrl: link.url, vnc: true });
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

  async function download(boxId: string, url: URL): Promise<{ path: string; bytes: Buffer }> {
    const path = pathParam(url);
    const entry = await launchedOr404(boxId);
    return { path, bytes: await client.readFile(entry.machineId, path, { maxBytes: maxFileBytes }) };
  }

  async function artifactRoute(boxId: string, url: URL, res: ServerResponse) {
    const { bytes } = await download(boxId, url);
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length, "cache-control": "no-store" });
    res.end(bytes);
  }

  async function readFileRoute(boxId: string, url: URL, res: ServerResponse) {
    const encoding = url.searchParams.get("encoding") === "base64" ? "base64" : "utf8";
    const { path, bytes } = await download(boxId, url);
    send(res, 200, { ok: true, path, encoding, size: bytes.length, content: bytes.toString(encoding) });
  }

  async function writeFileRoute(boxId: string, url: URL, req: IncomingMessage, res: ServerResponse) {
    const path = pathParam(url);
    const body = await readJson(req, MAX_UPLOAD_JSON_BYTES);
    if (typeof body.content !== "string") throw new HttpError(400, "invalid_content", "content must be a string");
    const bytes = Buffer.from(body.content, body.encoding === "base64" ? "base64" : "utf8");
    if (bytes.length > maxFileBytes) throw new HttpError(413, "payload_too_large", "file is too large");
    const entry = await launchedOr404(boxId);
    await client.writeFile(entry.machineId, path, bytes);
    send(res, 200, { ok: true, path, size: bytes.length });
  }

  const handle = boatHandler({
    token: options.token,
    log,
    now,
    translate,
    routes: {
      list: listRoute,
      create: createRoute,
      operation: operationRoute,
      get: getRoute,
      rename: renameRoute,
      remove: deleteRoute,
      stop: stopRoute,
      resume: resumeRoute,
      command: commandRoute,
      desktop: desktopRoute,
      artifact: artifactRoute,
      readFile: readFileRoute,
      writeFile: writeFileRoute,
    },
  });

  return {
    handle,
    /** For tests and diagnostics; never includes secrets. */
    snapshot: () => ({
      pending: [...pending.keys()], known: Object.fromEntries(known), deleted: [...deleted.keys()], preparing: [...preparing.keys()],
    }),
    /** Resolves when every desktop start and setup command started so far has finished. */
    settle: async () => {
      await Promise.all(preparing.values());
    },
  };
}

export async function startInstaboxAdapter(options: InstaboxAdapterOptions & { host?: string; port?: number }): Promise<{ server: Server; url: string; adapter: ReturnType<typeof createInstaboxAdapter> }> {
  const adapter = createInstaboxAdapter(options);
  const { server, url } = await listenBoat(adapter.handle, options);
  return { server, url, adapter };
}
