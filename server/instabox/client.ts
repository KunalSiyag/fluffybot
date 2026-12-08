// instabox HTTP API (https://api.instabox.sh/v1/openapi.json, read 2026-12-09): the calls the cloud computer adapter makes.
import { randomUUID } from "node:crypto";

export const INSTABOX_API = "https://api.instabox.sh";
const USER_AGENT = "fluffybot-instabox-adapter/0.1";
const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 45_000;
/** The API refuses longer commands; a longer job belongs in a background process. */
export const EXEC_MAX_SECONDS = 600;

export type InstaboxState =
  | "creating" | "starting" | "running" | "stopping" | "stopped" | "suspending" | "suspended" | "resuming"
  | "deleting" | "deleted" | "error";

export interface InstaboxMachine {
  id: string;
  name: string;
  state: InstaboxState | string;
  metadata?: Record<string, unknown> | null;
  runtime?: { ready?: boolean; hostUnreachable?: boolean } | null;
  cooldownUntil?: string | null;
  [key: string]: unknown;
}

export interface InstaboxOperation {
  id: string;
  machineId: string;
  type: string;
  state: "queued" | "running" | "succeeded" | "failed" | string;
  error?: { code?: string; message?: string } | null;
}

export interface InstaboxExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  signal?: string;
}

export interface InstaboxDesktopState {
  installed: boolean;
  installing: boolean;
  running: boolean;
  failed: boolean;
  hint?: string;
}

export interface CreateMachineBody {
  name: string;
  metadata: Record<string, string>;
  templateId?: string;
  snapshotId?: string;
  vcpus?: number;
  memMiB?: number;
  autoSuspendAfterSeconds?: number;
  /** Security: false and [] keep the account owner's Vault items and org Secrets off a bot's computer. */
  vault: false;
  secrets: [];
}

export class InstaboxError extends Error {
  status: number;
  code: string;
  retryable: boolean;

  constructor(status: number, message: string, code = "", retryable = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface InstaboxClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

type Query = Record<string, string | string[] | undefined>;

interface CallOptions {
  query?: Query;
  json?: unknown;
  body?: Buffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Sends a fresh Idempotency-Key, which the API requires on its mutations. */
  idempotent?: boolean;
}

export class InstaboxClient {
  readonly baseUrl: string;
  #apiKey: string;
  #fetch: typeof fetch;

  constructor({ apiKey, baseUrl = INSTABOX_API, fetch: fetchImpl = fetch }: InstaboxClientOptions) {
    this.#apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.#fetch = fetchImpl;
  }

  async #call(method: string, path: string, { query, json, body, headers = {}, timeoutMs = READ_TIMEOUT_MS, signal, idempotent = false }: CallOptions = {}): Promise<Response> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [name, value] of Object.entries(query ?? {})) {
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) url.searchParams.append(name, item);
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await this.#fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          "user-agent": USER_AGENT,
          accept: "application/json",
          ...(json !== undefined ? { "content-type": "application/json" } : {}),
          ...(body ? { "content-type": "application/octet-stream" } : {}),
          ...(idempotent && !headers["idempotency-key"] ? { "idempotency-key": `fluffybot-${randomUUID()}` } : {}),
          ...headers,
        },
        body: json !== undefined ? JSON.stringify(json) : body ? new Uint8Array(body) : undefined,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new InstaboxError(0, `instabox could not be reached: ${error instanceof Error ? error.message : String(error)}`, "unreachable", true);
    }
    if (res.ok) return res;
    const parsed = (await res.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown; retryable?: unknown } } | null;
    const error = parsed?.error;
    throw new InstaboxError(
      res.status,
      typeof error?.message === "string" && error.message ? error.message : `HTTP ${res.status}`,
      typeof error?.code === "string" ? error.code : "",
      error?.retryable === true,
    );
  }

  async #json<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
    const res = await this.#call(method, path, options);
    return (await res.json()) as T;
  }

  async listMachines({ metadata = {}, cursor, limit = 100 }: { metadata?: Record<string, string>; cursor?: string; limit?: number } = {}) {
    const body = await this.#json<{ machines?: InstaboxMachine[]; nextCursor?: string | null }>("GET", "/v1/machines", {
      query: { limit: String(limit), cursor, metadata: Object.entries(metadata).map(([key, value]) => `${key}:${value}`) },
    });
    return { machines: Array.isArray(body.machines) ? body.machines : [], nextCursor: typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null };
  }

  getMachine(id: string): Promise<InstaboxMachine> {
    return this.#json("GET", `/v1/machines/${encodeURIComponent(id)}`);
  }

  createMachine(body: CreateMachineBody, idempotencyKey: string): Promise<InstaboxOperation> {
    return this.#json("POST", "/v1/machines", { json: body, headers: { "idempotency-key": idempotencyKey }, timeoutMs: WRITE_TIMEOUT_MS });
  }

  updateMachine(id: string, patch: { name?: string; metadata?: Record<string, string> }): Promise<InstaboxMachine> {
    return this.#json("PATCH", `/v1/machines/${encodeURIComponent(id)}`, { json: patch, idempotent: true });
  }

  deleteMachine(id: string): Promise<InstaboxOperation> {
    return this.#json("DELETE", `/v1/machines/${encodeURIComponent(id)}`, { headers: { "x-confirm-delete": id }, idempotent: true, timeoutMs: WRITE_TIMEOUT_MS });
  }

  /** suspend keeps running programs; resume wakes a suspended machine; start boots a stopped one. */
  lifecycle(id: string, action: "suspend" | "resume" | "start"): Promise<InstaboxOperation> {
    return this.#json("POST", `/v1/machines/${encodeURIComponent(id)}/${action}`, { json: {}, idempotent: true, timeoutMs: WRITE_TIMEOUT_MS });
  }

  exec(id: string, { cmd, envs, timeoutSeconds = 60 }: { cmd: string; envs?: Record<string, string>; timeoutSeconds?: number }, signal?: AbortSignal): Promise<InstaboxExecResult> {
    const seconds = Math.max(1, Math.min(EXEC_MAX_SECONDS, Math.ceil(timeoutSeconds)));
    return this.#json("POST", `/v1/machines/${encodeURIComponent(id)}/exec`, {
      json: { cmd, timeoutSeconds: seconds, ...(envs && Object.keys(envs).length ? { envs } : {}) },
      timeoutMs: (seconds + 30) * 1_000,
      signal,
    });
  }

  async readFile(id: string, path: string, { maxBytes }: { maxBytes: number }): Promise<Buffer> {
    const res = await this.#call("GET", `/v1/machines/${encodeURIComponent(id)}/files/content`, { query: { path }, timeoutMs: 60_000 });
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new InstaboxError(413, "file is too large", "too_large");
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new InstaboxError(413, "file is too large", "too_large");
    return bytes;
  }

  async writeFile(id: string, path: string, bytes: Buffer): Promise<void> {
    await this.#call("PUT", `/v1/machines/${encodeURIComponent(id)}/files`, { query: { path, parents: "true" }, body: bytes, timeoutMs: 120_000 });
  }

  desktop(id: string, action: "status" | "install" | "start"): Promise<InstaboxDesktopState> {
    return this.#json("POST", `/v1/machines/${encodeURIComponent(id)}/desktop`, { json: { action }, timeoutMs: WRITE_TIMEOUT_MS });
  }

  /** A link to the dashboard's desktop viewer that works without signing in until it expires. */
  desktopLink(id: string, { viewOnly, ttlSeconds }: { viewOnly: boolean; ttlSeconds: number }): Promise<{ url: string; expiresAt: string }> {
    return this.#json("POST", `/v1/machines/${encodeURIComponent(id)}/desktop/stream`, { json: { viewOnly, ttlSeconds } });
  }
}
