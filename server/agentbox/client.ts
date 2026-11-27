// Minimal GMI Agentbox REST client. Wire shapes come from the official SDKs (gmi-agentbox-sdk 0.1.0b6, agentbox-sdk-go);
// see docs/fluffybot/agentbox-api.md. The SDKs never retry; this client retries 429 always and 5xx/network only when the
// request is safe to repeat, so a launch or an execution is never duplicated.

export const AGENTBOX_DEFAULT_BASE_URL = "https://api.gmi-serving.com/v1/agents";
const USER_AGENT = "fluffybot-agentbox-adapter/0.1";
const RETRY_DELAYS_MS = [250, 750, 2_000, 4_000] as const;
const MAX_RETRY_AFTER_MS = 10_000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AgentboxClientOptions {
  apiKey: string;
  baseUrl?: string;
  /** Per attempt; the SDKs default to 30 s. */
  timeoutMs?: number;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
}

/** `status` 0 means the service could not be reached or the attempt timed out. */
export class AgentboxError extends Error {
  status: number;
  code: string | null;
  details: Record<string, unknown>;

  constructor(status: number, message: string, code: string | null = null, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "AgentboxError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface AgentboxAgent {
  id: string;
  slug: string;
  idc?: string | null;
  runtime?: string | null;
  template_build_status?: string | null;
  [key: string]: unknown;
}

export interface AgentboxSandbox {
  id: string;
  task_status?: string | null;
  status?: string | null;
  endpoint_url?: string | null;
  metadata?: Record<string, unknown> | null;
  display_name?: string | null;
  last_error?: string | null;
  deployment_slug?: string | null;
  [key: string]: unknown;
}

/** A Sandbox v2 durable snapshot: a sandbox's disk, launchable as a new sandbox once `ready`. */
export interface AgentboxSnapshot {
  id: string;
  /** creating, ready, error, deleting or delete_failed. */
  status: string;
  idc: string | null;
  metadata: Record<string, string>;
  createdAt: string;
}

export interface AgentboxPage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface AgentboxExecution {
  execution_id?: string;
  id?: string;
  status?: string;
  exit_code?: number | null;
  stdout?: string;
  stderr?: string;
  stdout_truncated?: boolean;
  stderr_truncated?: boolean;
  [key: string]: unknown;
}

export interface LaunchParams {
  instanceType?: string;
  idcName?: string;
  templateId?: string;
  metadata?: Record<string, string>;
  timeoutSeconds?: number;
  snapshotId?: string;
  displayName?: string;
  /** Sandbox v2 only: pause instead of deleting when the lifetime expires. */
  autoPause?: boolean;
  /** Sandbox v2 only: require a traffic token on port URLs (breaks plain browser links). */
  secure?: boolean;
  /** Sandbox v2 only: replaces the key derived from the Boat id, for a second launch under the same id. */
  idempotencyKey?: string;
}

export const sandboxStatus = (sandbox: AgentboxSandbox): string =>
  String(sandbox.task_status || sandbox.status || "").toLowerCase();

export const executionId = (execution: AgentboxExecution): string | null =>
  (typeof execution.execution_id === "string" && execution.execution_id)
  || (typeof execution.id === "string" && execution.id)
  || null;

/** Unfinished per the docs: pending, running, cancelling. */
export const executionFinished = (execution: AgentboxExecution): boolean =>
  !["pending", "running", "cancelling", ""].includes(String(execution.status ?? "").toLowerCase());

interface RequestSpec {
  method: string;
  path: string;
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  body?: Uint8Array;
  contentType?: string;
  /** Safe to send again after a 5xx or a dropped connection. */
  idempotent: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function errorFrom(status: number, payload: unknown): AgentboxError {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const body = payload as Record<string, unknown>;
    const error = typeof body.error === "string" && body.error ? body.error : null;
    const text = typeof body.message === "string" && body.message ? body.message : null;
    const code = typeof body.code === "string" && body.code ? body.code : error;
    const details = body.details && typeof body.details === "object" && !Array.isArray(body.details)
      ? body.details as Record<string, unknown>
      : {};
    return new AgentboxError(status, text ?? error ?? "Request failed", code, details);
  }
  return new AgentboxError(status, "Request failed");
}

export function retryAfterMs(res: Response): number | null {
  const header = res.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS);
  return null;
}

export function multipart(path: string, content: Uint8Array): { body: Uint8Array; contentType: string } {
  const boundary = `----fluffybot-${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const filename = (path.split("/").pop() || "file").replace(/["\r\n]/g, "_");
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n`
    + "Content-Type: application/octet-stream\r\n\r\n",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, content, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

export function validateSandboxPath(path: string): void {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    throw new AgentboxError(400, "path is not valid", "invalid_path");
  }
  if (!decoded.startsWith("/")) throw new AgentboxError(400, "path must be absolute", "invalid_path");
  if (decoded.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new AgentboxError(400, "path must not contain . or .. segments", "invalid_path");
  }
}

export class AgentboxClient {
  readonly baseUrl: string;
  #apiKey: string;
  #timeoutMs: number;
  #fetch: FetchLike;
  #sleep: (ms: number) => Promise<void>;
  #retryDelaysMs: readonly number[];

  constructor(options: AgentboxClientOptions) {
    const apiKey = options.apiKey?.trim();
    if (!apiKey) throw new Error("GMI_AGENTBOX_API_KEY is required");
    this.#apiKey = apiKey;
    this.baseUrl = (options.baseUrl?.trim() || AGENTBOX_DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  }

  async #send(spec: RequestSpec): Promise<Response> {
    const url = new URL(`${this.baseUrl}/${spec.path.replace(/^\/+/, "")}`);
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== undefined) url.searchParams.append(key, String(value));
    }
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": USER_AGENT,
      authorization: `Bearer ${this.#apiKey}`,
    };
    let body: string | Uint8Array | undefined;
    if (spec.json !== undefined) {
      body = JSON.stringify(spec.json);
      headers["content-type"] = "application/json";
    } else if (spec.body) {
      body = spec.body;
      headers["content-type"] = spec.contentType ?? "application/octet-stream";
    }

    for (let attempt = 0; ; attempt += 1) {
      spec.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(spec.timeoutMs ?? this.#timeoutMs);
      let res: Response;
      try {
        res = await this.#fetch(url.toString(), {
          method: spec.method,
          headers,
          body: body as RequestInit["body"],
          signal: spec.signal ? AbortSignal.any([spec.signal, timeout]) : timeout,
        });
      } catch (error) {
        if (spec.signal?.aborted) throw error;
        const delay = this.#retryDelaysMs[attempt];
        if (spec.idempotent && delay !== undefined) {
          await this.#sleep(delay);
          continue;
        }
        const reason = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "could not be reached";
        throw new AgentboxError(0, `Agentbox ${reason}`, "transport");
      }
      const retryable = res.status === 429 || (spec.idempotent && res.status >= 500 && res.status !== 501);
      const delay = this.#retryDelaysMs[attempt];
      if (retryable && delay !== undefined) {
        await res.body?.cancel().catch(() => {});
        await this.#sleep(retryAfterMs(res) ?? delay);
        continue;
      }
      if (res.status >= 400) {
        const text = await res.text().catch(() => "");
        let payload: unknown = null;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch {
          payload = null;
        }
        throw errorFrom(res.status, payload);
      }
      return res;
    }
  }

  async #json<T>(spec: RequestSpec): Promise<{ status: number; data: T }> {
    const res = await this.#send(spec);
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new AgentboxError(502, "Agentbox returned a response that is not JSON", "invalid_response");
      }
    }
    return { status: res.status, data: (data ?? {}) as T };
  }

  async getAgent(slug: string): Promise<AgentboxAgent> {
    return (await this.#json<AgentboxAgent>({ method: "GET", path: `/deployments/${encodeURIComponent(slug)}`, idempotent: true })).data;
  }

  /** POST /deployments/{slug}/tasks; answers 202 {task_id, status}. Never retried on 5xx: it could launch twice. */
  async launch(slug: string, params: LaunchParams): Promise<{ taskId: string; status: string }> {
    const body: Record<string, unknown> = {};
    if (params.idcName) body.idc_name = params.idcName;
    if (params.instanceType) body.instance_type = params.instanceType;
    if (params.templateId) body.template_id = params.templateId;
    if (params.displayName) body.display_name = params.displayName;
    if (params.metadata && Object.keys(params.metadata).length) body.metadata = params.metadata;
    if (params.timeoutSeconds) body.timeout_seconds = params.timeoutSeconds;
    if (params.snapshotId) body.snapshot_id = params.snapshotId;
    const { data } = await this.#json<{ task_id?: unknown; status?: unknown }>({
      method: "POST",
      path: `/deployments/${encodeURIComponent(slug)}/tasks`,
      json: body,
      idempotent: false,
    });
    if (typeof data.task_id !== "string" || !data.task_id) {
      throw new AgentboxError(502, "Agentbox launch returned no task id", "invalid_response");
    }
    return { taskId: data.task_id, status: typeof data.status === "string" ? data.status : "pending" };
  }

  async getSandbox(id: string, signal?: AbortSignal): Promise<AgentboxSandbox> {
    const { data } = await this.#json<AgentboxSandbox>({ method: "GET", path: `/tasks/${encodeURIComponent(id)}`, idempotent: true, signal });
    return { ...data, id: typeof data.id === "string" && data.id ? data.id : id };
  }

  async listSandboxes(
    options: { metadata?: Record<string, string>; page?: number; pageSize?: number; status?: string[] } = {},
  ): Promise<AgentboxPage<AgentboxSandbox>> {
    const query: Record<string, string | number | undefined> = {
      page: options.page ?? 1,
      page_size: options.pageSize ?? 20,
      status: options.status?.length ? options.status.join(",") : undefined,
    };
    for (const [key, value] of Object.entries(options.metadata ?? {})) query[`metadata[${key}]`] = value;
    const { data } = await this.#json<Partial<AgentboxPage<AgentboxSandbox>>>({ method: "GET", path: "/tasks", query, idempotent: true });
    return {
      items: Array.isArray(data.items) ? data.items : [],
      total: typeof data.total === "number" ? data.total : 0,
      page: typeof data.page === "number" ? data.page : (options.page ?? 1),
      page_size: typeof data.page_size === "number" ? data.page_size : (options.pageSize ?? 20),
    };
  }

  async deleteSandbox(id: string): Promise<void> {
    await this.#json({ method: "DELETE", path: `/tasks/${encodeURIComponent(id)}`, idempotent: true });
  }

  async pause(id: string): Promise<{ state: string | null }> {
    const { data } = await this.#json<{ state?: unknown }>({ method: "POST", path: `/tasks/${encodeURIComponent(id)}/pause`, idempotent: true });
    return { state: typeof data.state === "string" ? data.state : null };
  }

  async resume(id: string, timeoutSeconds?: number): Promise<{ state: string | null }> {
    const { data } = await this.#json<{ state?: unknown }>({
      method: "POST",
      path: `/tasks/${encodeURIComponent(id)}/resume`,
      json: timeoutSeconds ? { timeout_seconds: timeoutSeconds } : undefined,
      idempotent: true,
    });
    return { state: typeof data.state === "string" ? data.state : null };
  }

  /** `accepted` (HTTP 202) means the command is still running: poll getExecution. */
  async execute(
    id: string,
    command: string,
    options: { wait?: boolean; waitTimeoutSeconds?: number; signal?: AbortSignal } = {},
  ): Promise<{ accepted: boolean; execution: AgentboxExecution }> {
    const wait = options.wait ?? true;
    const json: Record<string, unknown> = { command, wait };
    if (wait && options.waitTimeoutSeconds) json.wait_timeout_seconds = Math.max(1, Math.min(25, Math.round(options.waitTimeoutSeconds)));
    const { status, data } = await this.#json<AgentboxExecution>({
      method: "POST",
      path: `/tasks/${encodeURIComponent(id)}/executions`,
      json,
      idempotent: false,
      signal: options.signal,
      // The synchronous wait is up to 25 s, so the attempt needs more than the default.
      timeoutMs: Math.max(this.#timeoutMs, 40_000),
    });
    return { accepted: status === 202, execution: data };
  }

  async getExecution(id: string, executionId: string, signal?: AbortSignal): Promise<AgentboxExecution> {
    return (await this.#json<AgentboxExecution>({
      method: "GET",
      path: `/tasks/${encodeURIComponent(id)}/executions/${encodeURIComponent(executionId)}`,
      idempotent: true,
      signal,
    })).data;
  }

  async cancelExecution(id: string, executionId: string): Promise<AgentboxExecution> {
    return (await this.#json<AgentboxExecution>({
      method: "POST",
      path: `/tasks/${encodeURIComponent(id)}/executions/${encodeURIComponent(executionId)}/cancel`,
      idempotent: true,
    })).data;
  }

  async uploadFile(id: string, path: string, content: Uint8Array): Promise<unknown> {
    validateSandboxPath(path);
    const { body, contentType } = multipart(path, content);
    return (await this.#json({
      method: "POST",
      path: `/tasks/${encodeURIComponent(id)}/files`,
      query: { path },
      body,
      contentType,
      idempotent: true,
      timeoutMs: Math.max(this.#timeoutMs, 120_000),
    })).data;
  }

  /** Throws 413 `file_too_large` past `maxBytes` instead of buffering it. */
  async downloadFile(id: string, path: string, options: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
    validateSandboxPath(path);
    const res = await this.#send({
      method: "GET",
      path: `/tasks/${encodeURIComponent(id)}/files`,
      query: { path },
      idempotent: true,
      signal: options.signal,
      timeoutMs: Math.max(this.#timeoutMs, 120_000),
    });
    const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new AgentboxError(413, "file is larger than the adapter allows", "file_too_large");
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new AgentboxError(413, "file is larger than the adapter allows", "file_too_large");
    return bytes;
  }
}
