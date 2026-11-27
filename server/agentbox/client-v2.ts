// GMI Sandbox API v2 client (docs/fluffybot/sandbox-v2-api.md). Two planes: the control plane
// (Bearer compute key) manages templates and sandboxes; each sandbox's own data plane
// (X-Access-Token on https://{sandbox_key}.{domain}) runs commands and moves files. The data-plane
// address and token come from create/connect and are cached here; a data-plane 401 drops the cache
// and reconnects once, because connect re-signs the token when the lifetime moved.
//
// Creates and executions carry an Idempotency-Key, so unlike the v1 client a launch or a command is
// safe to repeat after a 5xx or a dropped connection. The launch key derives from the Boat id, so
// even a retried launch across an adapter restart replays the first create instead of billing twice.
import { createHash, randomBytes } from "node:crypto";

import {
  AgentboxError,
  multipart,
  retryAfterMs,
  validateSandboxPath,
  type AgentboxAgent,
  type AgentboxExecution,
  type AgentboxPage,
  type AgentboxSandbox,
  type AgentboxSnapshot,
  type LaunchParams,
} from "./client.ts";

export const AGENTBOX_V2_DEFAULT_BASE_URL = "https://console.gmicloud.ai/api/v2";
const USER_AGENT = "fluffybot-agentbox-adapter/0.2";
const RETRY_DELAYS_MS = [250, 750, 2_000, 4_000] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AgentboxV2ClientOptions {
  apiKey: string;
  baseUrl?: string;
  /** Per attempt; the SDKs default to 30 s. */
  timeoutMs?: number;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
  /** Lifetime sent on create and resume. v2 defaults an omitted timeout to 300 s, which would
   * delete a computer minutes after launch, so a value is always sent. */
  defaultTimeoutSeconds?: number;
}

interface Connection {
  sandboxKey: string;
  domain: string;
  accessToken: string;
}

interface RequestSpec {
  method: string;
  path: string;
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  body?: Uint8Array;
  contentType?: string;
  headers?: Record<string, string>;
  /** Safe to send again after a 5xx or a dropped connection. */
  idempotent: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

function snapshotFrom(data: Record<string, unknown>): AgentboxSnapshot {
  const raw = data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata) ? data.metadata : {};
  return {
    id: str(data.snapshot_id),
    status: str(data.status),
    idc: str(data.idc_name) || null,
    metadata: Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    createdAt: str(data.created_at),
  };
}

function errorFrom(status: number, payload: unknown): AgentboxError {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const body = payload as Record<string, unknown>;
    const message = typeof body.message === "string" && body.message ? body.message : "Request failed";
    const code = typeof body.code === "string" && body.code ? body.code : null;
    const details = body.details && typeof body.details === "object" && !Array.isArray(body.details)
      ? body.details as Record<string, unknown>
      : {};
    return new AgentboxError(status, message, code, details);
  }
  return new AgentboxError(status, "Request failed");
}

export interface TemplateSpec {
  name: string;
  image: string;
  idc: string;
  product: string;
}

/** The Template an account without one gets, from FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE; none without that image. */
export function templateSpecFromEnv(env: NodeJS.ProcessEnv, name: string): TemplateSpec | undefined {
  const image = env.FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE?.trim();
  if (!image) return undefined;
  return {
    name,
    image,
    idc: env.FLUFFYBOT_AGENTBOX_IDC?.trim() || "us-central-iowa16",
    product: env.FLUFFYBOT_AGENTBOX_PRODUCT?.trim() || "gmi.sandbox.medium",
  };
}

/** The bots' computer as sandbox/gmi-template.json describes it; a test keeps the two the same. */
export function templateBody(spec: TemplateSpec): Record<string, unknown> {
  return {
    name: spec.name,
    idc_name: spec.idc,
    resources: { type: "preset", product: spec.product },
    build: {
      source: { type: "image", image: spec.image },
      envs: { SCREEN_GEOMETRY: "1440x900x24" },
      start_cmd: "/usr/local/bin/fluffybot-desktop-start",
    },
    description: "FluffyBot bot computer: Ubuntu 24.04, Xvfb :0 + XFCE, AT-SPI, Chrome (CDP 127.0.0.1:9222), agent-desktop, agent-browser. In-app viewer via fluffybot-vnc-relay (outbound); no public noVNC unless FLUFFYBOT_NOVNC=1.",
    labels: { fluffybot: "sandbox" },
  };
}

export class AgentboxV2Client {
  readonly baseUrl: string;
  #apiKey: string;
  #timeoutMs: number;
  #fetch: FetchLike;
  #sleep: (ms: number) => Promise<void>;
  #retryDelaysMs: readonly number[];
  #defaultTimeoutSeconds: number;
  #connections = new Map<string, Connection>();
  #connecting = new Map<string, Promise<Connection>>();

  constructor(options: AgentboxV2ClientOptions) {
    const apiKey = options.apiKey?.trim();
    if (!apiKey) throw new Error("GMI_AGENTBOX_API_KEY is required");
    this.#apiKey = apiKey;
    this.baseUrl = (options.baseUrl?.trim() || AGENTBOX_V2_DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.#defaultTimeoutSeconds = options.defaultTimeoutSeconds ?? 86_400;
  }

  async #send(spec: RequestSpec, base: string, auth: Record<string, string>): Promise<Response> {
    const url = new URL(`${base}/${spec.path.replace(/^\/+/, "")}`);
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== undefined) url.searchParams.append(key, String(value));
    }
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": USER_AGENT,
      ...auth,
      ...spec.headers,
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

  async #json(spec: RequestSpec, base = this.baseUrl, auth?: Record<string, string>): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await this.#send(spec, base, auth ?? { authorization: `Bearer ${this.#apiKey}` });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new AgentboxError(502, "Agentbox returned a response that is not JSON", "invalid_response");
      }
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new AgentboxError(502, "Agentbox returned a response that is not a JSON object", "invalid_response");
    }
    return { status: res.status, data: data as Record<string, unknown> };
  }

  /** Control-plane call, unwrapping the {request_id, data} envelope single-object endpoints use. */
  async #control(spec: RequestSpec): Promise<{ status: number; data: Record<string, unknown> }> {
    const { status, data } = await this.#json(spec);
    const inner = data.data;
    if (!inner || typeof inner !== "object" || Array.isArray(inner)) {
      throw new AgentboxError(502, "Agentbox returned no data object", "invalid_response");
    }
    return { status, data: inner as Record<string, unknown> };
  }

  /** Data-plane call against one sandbox's host, reconnecting once when the token is refused. */
  async #data<T>(sandboxId: string, fn: (base: string, token: string) => Promise<T>): Promise<T> {
    let connection = await this.#connection(sandboxId);
    try {
      return await fn(`https://${connection.sandboxKey}.${connection.domain}`, connection.accessToken);
    } catch (error) {
      if (!(error instanceof AgentboxError) || error.status !== 401) throw error;
      this.#connections.delete(sandboxId);
      connection = await this.#connection(sandboxId);
      return fn(`https://${connection.sandboxKey}.${connection.domain}`, connection.accessToken);
    }
  }

  async #connection(sandboxId: string): Promise<Connection> {
    const cached = this.#connections.get(sandboxId);
    if (cached) return cached;
    let job = this.#connecting.get(sandboxId);
    if (!job) {
      job = this.connect(sandboxId).finally(() => {
        this.#connecting.delete(sandboxId);
      });
      this.#connecting.set(sandboxId, job);
    }
    return job;
  }

  /** Refreshes and caches the data-plane address and token. Connect is extend-only, so repeating it is safe. */
  async connect(sandboxId: string, timeoutSeconds?: number): Promise<Connection> {
    const { data } = await this.#control({
      method: "POST",
      path: `/sandboxes/${encodeURIComponent(sandboxId)}/connect`,
      json: timeoutSeconds ? { timeout: timeoutSeconds } : undefined,
      idempotent: true,
    });
    const connection = {
      sandboxKey: str(data.sandbox_key),
      domain: str(data.domain),
      accessToken: str(data.sandbox_access_token),
    };
    if (!connection.sandboxKey || !connection.domain || !connection.accessToken) {
      throw new AgentboxError(502, "Agentbox connect returned no data-plane address or token", "invalid_response");
    }
    this.#connections.set(sandboxId, connection);
    return connection;
  }

  /**
   * Registers the Template when this organization has none by that name, so a person's first cloud computer needs
   * no console step. GMI then builds the image, which takes a few minutes; until it is ready, getAgent answers 409.
   */
  async ensureTemplate(spec: TemplateSpec): Promise<"exists" | "registered"> {
    const { data } = await this.#json({
      method: "GET",
      path: "/templates",
      query: { name: spec.name, page: 1, page_size: 100 },
      idempotent: true,
    });
    if (Array.isArray(data.items) && data.items.length > 0) return "exists";
    await this.#control({
      method: "POST",
      path: "/templates",
      json: templateBody(spec),
      headers: { "idempotency-key": `fluffybot-template-${createHash("sha256").update(`${spec.name} ${spec.image}`).digest("hex").slice(0, 32)}` },
      idempotent: true,
    });
    return "registered";
  }

  /** Resolves a Template by id or by exact name, for the adapter's getAgent slot. */
  async getAgent(ref: string, idc?: string): Promise<AgentboxAgent> {
    const name = ref.trim();
    let template: Record<string, unknown> | null = null;
    if (UUID.test(name)) {
      const { data } = await this.#control({
        method: "GET",
        path: `/templates/${encodeURIComponent(name)}`,
        query: { idc_name: idc },
        idempotent: true,
      });
      template = data;
    } else {
      // Template names are unique per organization and data center only, so a name used in two
      // IDCs is ambiguous unless the caller pins one.
      const { data } = await this.#json({
        method: "GET",
        path: "/templates",
        query: { name, idc_name: idc, page: 1, page_size: 100 },
        idempotent: true,
      });
      const items = Array.isArray(data.items) ? data.items : [];
      if (items.length > 1) {
        throw new AgentboxError(400, `the Agentbox template name ${name} exists in more than one data center; set FLUFFYBOT_AGENTBOX_IDC`, "ambiguous_template");
      }
      template = (items[0] ?? null) as Record<string, unknown> | null;
    }
    if (!template) throw new AgentboxError(404, `Agentbox template ${name} not found`, "not_found");
    const status = str(template.status);
    const build = str(template.latest_build_status);
    if (status !== "ready" || (build && build !== "ready")) {
      throw new AgentboxError(409, `the Agentbox template ${name} is not ready (status ${status || "?"}, build ${build || "?"})`, "template_not_ready");
    }
    return {
      id: str(template.id),
      slug: str(template.name) || name,
      idc: str(template.idc_name) || null,
      runtime: "sandbox",
      template_build_status: build || null,
    };
  }

  /** POST /sandboxes. The Idempotency-Key makes retries and cross-restart replays return the first sandbox. */
  async launch(ref: string, params: LaunchParams): Promise<{ taskId: string; status: string }> {
    const body: Record<string, unknown> = { template_id: params.templateId ?? ref };
    if (params.snapshotId) {
      delete body.template_id;
      body.snapshot_id = params.snapshotId;
    }
    if (params.idcName) body.idc_name = params.idcName;
    body.timeout = params.timeoutSeconds ?? this.#defaultTimeoutSeconds;
    body.auto_pause = params.autoPause ?? true;
    body.secure = params.secure ?? false;
    if (params.metadata && Object.keys(params.metadata).length) body.metadata = params.metadata;
    const boatId = params.metadata?.boat_id;
    const idempotencyKey = params.idempotencyKey ?? (boatId && /^[\x21-\x7e]{1,40}$/.test(boatId)
      ? `fluffybot-launch-${boatId}`
      : `fluffybot-launch-${randomBytes(12).toString("hex")}`);
    const { data } = await this.#control({
      method: "POST",
      path: "/sandboxes",
      json: body,
      headers: { "idempotency-key": idempotencyKey },
      idempotent: true,
    });
    const id = str(data.id);
    if (!id) throw new AgentboxError(502, "Agentbox launch returned no sandbox id", "invalid_response");
    const connection = { sandboxKey: str(data.sandbox_key), domain: str(data.domain), accessToken: str(data.sandbox_access_token) };
    if (connection.sandboxKey && connection.domain && connection.accessToken) this.#connections.set(id, connection);
    return { taskId: id, status: "provisioning" };
  }

  async getSandbox(id: string, signal?: AbortSignal): Promise<AgentboxSandbox> {
    const { data } = await this.#control({ method: "GET", path: `/sandboxes/${encodeURIComponent(id)}`, idempotent: true, signal });
    const state = str(data.state);
    return { ...data, id: str(data.id) || id, status: state, task_status: state };
  }

  async listSandboxes(
    options: { metadata?: Record<string, string>; page?: number; pageSize?: number; status?: string[] } = {},
  ): Promise<AgentboxPage<AgentboxSandbox>> {
    const query: Record<string, string | number | undefined> = {
      page: options.page ?? 1,
      page_size: options.pageSize ?? 20,
      state: options.status?.length ? options.status.join(",") : undefined,
    };
    for (const [key, value] of Object.entries(options.metadata ?? {})) query[`metadata[${key}]`] = value;
    const { data } = await this.#json({ method: "GET", path: "/sandboxes", query, idempotent: true });
    const items = (Array.isArray(data.items) ? data.items : []) as Record<string, unknown>[];
    return {
      items: items.map((item) => {
        const state = str(item.state);
        return { ...item, id: str(item.id), status: state, task_status: state };
      }),
      total: typeof data.total === "number" ? data.total : 0,
      page: typeof data.page === "number" ? data.page : (options.page ?? 1),
      page_size: typeof data.page_size === "number" ? data.page_size : (options.pageSize ?? 20),
    };
  }

  async deleteSandbox(id: string): Promise<void> {
    await this.#control({ method: "DELETE", path: `/sandboxes/${encodeURIComponent(id)}`, idempotent: true });
    this.#connections.delete(id);
  }

  async pause(id: string): Promise<{ state: string | null }> {
    const { data } = await this.#control({ method: "POST", path: `/sandboxes/${encodeURIComponent(id)}/pause`, idempotent: true });
    return { state: str(data.state) || null };
  }

  /** Resume always pins a fresh lifetime: a sandbox paused by expiry has no runtime left to default to. */
  async resume(id: string, timeoutSeconds?: number): Promise<{ state: string | null }> {
    const { data } = await this.#control({
      method: "POST",
      path: `/sandboxes/${encodeURIComponent(id)}/resume`,
      json: { timeout: timeoutSeconds ?? this.#defaultTimeoutSeconds },
      idempotent: true,
    });
    // Connect re-reads domain and token after a resume; drop the old ones.
    this.#connections.delete(id);
    return { state: str(data.state) || null };
  }

  /** Metadata replaces as a whole, so the caller passes the full map. */
  async updateMetadata(id: string, metadata: Record<string, string>): Promise<void> {
    await this.#control({ method: "PATCH", path: `/sandboxes/${encodeURIComponent(id)}`, json: { metadata }, idempotent: true });
  }

  /** Captures a running sandbox's disk; poll getSnapshot until it leaves `creating`. */
  async createSnapshot(sandboxId: string, metadata: Record<string, string>, idempotencyKey: string): Promise<AgentboxSnapshot> {
    const { data } = await this.#control({
      method: "POST",
      path: "/snapshots",
      json: { sandbox_id: sandboxId, metadata },
      headers: { "idempotency-key": idempotencyKey },
      idempotent: true,
    });
    const snapshot = snapshotFrom(data);
    if (!snapshot.id) throw new AgentboxError(502, "Agentbox snapshot create returned no snapshot id", "invalid_response");
    return snapshot;
  }

  async getSnapshot(id: string): Promise<AgentboxSnapshot> {
    const { data } = await this.#control({ method: "GET", path: `/snapshots/${encodeURIComponent(id)}`, idempotent: true });
    return { ...snapshotFrom(data), id: str(data.snapshot_id) || id };
  }

  async listSnapshots(options: { page?: number; pageSize?: number } = {}): Promise<AgentboxPage<AgentboxSnapshot>> {
    const { data } = await this.#json({
      method: "GET",
      path: "/snapshots",
      query: { page: options.page ?? 1, page_size: options.pageSize ?? 100 },
      idempotent: true,
    });
    const items = (Array.isArray(data.items) ? data.items : []) as Record<string, unknown>[];
    return {
      items: items.map(snapshotFrom),
      total: typeof data.total === "number" ? data.total : 0,
      page: typeof data.page === "number" ? data.page : (options.page ?? 1),
      page_size: typeof data.page_size === "number" ? data.page_size : (options.pageSize ?? 100),
    };
  }

  /** Deletion completes asynchronously; 409 while a sandbox launched from the snapshot is still active. */
  async deleteSnapshot(id: string): Promise<void> {
    await this.#json({ method: "DELETE", path: `/snapshots/${encodeURIComponent(id)}`, idempotent: true });
  }

  /** Opens the sandbox's interactive shell (one per sandbox; it outlives a disconnect) and returns where to attach.
   * GMI answers 202 while the session is still being created. */
  async openShell(id: string): Promise<{ url: string; token: string }> {
    return this.#data(id, async (base, token) => {
      for (let attempt = 0; ; attempt += 1) {
        const { status, data } = await this.#json({ method: "POST", path: "/shell", json: {}, idempotent: true }, base, { "x-access-token": token });
        const connectUrl = str(data.connect_url);
        if (status !== 202 && connectUrl.startsWith("/")) return { url: `${base.replace(/^http/, "ws")}${connectUrl}`, token };
        if (status !== 202 || attempt >= 40) throw new AgentboxError(502, "Agentbox did not open a shell session", "invalid_response");
        await this.#sleep(250);
      }
    });
  }

  /** Destroys the sandbox's shell session and whatever runs in it. */
  async closeShell(id: string): Promise<void> {
    await this.#data(id, (base, token) =>
      this.#json({ method: "POST", path: "/shell/control", json: { action: "close" }, idempotent: true }, base, { "x-access-token": token }));
  }

  /** `accepted` (HTTP 202) means the command is still running: poll getExecution. */
  async execute(
    id: string,
    command: string,
    options: { wait?: boolean; waitTimeoutSeconds?: number; signal?: AbortSignal } = {},
  ): Promise<{ accepted: boolean; execution: AgentboxExecution }> {
    const wait = options.wait ?? true;
    const query: Record<string, string | number | undefined> = { wait: wait ? "true" : "false" };
    if (wait && options.waitTimeoutSeconds) {
      query.wait_timeout_seconds = Math.max(1, Math.min(25, Math.round(options.waitTimeoutSeconds)));
    }
    return this.#data(id, async (base, token) => {
      const { status, data } = await this.#json({
        method: "POST",
        path: "/executions",
        query,
        json: { action: "exec", parameters: { command } },
        headers: { "idempotency-key": `fluffybot-exec-${randomBytes(12).toString("hex")}` },
        idempotent: true,
        signal: options.signal,
        // The synchronous wait is up to 25 s, so the attempt needs more than the default.
        timeoutMs: Math.max(this.#timeoutMs, 40_000),
      }, base, { "x-access-token": token });
      return { accepted: status === 202, execution: data as AgentboxExecution };
    });
  }

  async getExecution(id: string, executionId: string, signal?: AbortSignal): Promise<AgentboxExecution> {
    return this.#data(id, async (base, token) =>
      (await this.#json({
        method: "GET",
        path: `/executions/${encodeURIComponent(executionId)}`,
        idempotent: true,
        signal,
      }, base, { "x-access-token": token })).data as AgentboxExecution);
  }

  async cancelExecution(id: string, executionId: string): Promise<AgentboxExecution> {
    return this.#data(id, async (base, token) =>
      (await this.#json({
        method: "POST",
        path: `/executions/${encodeURIComponent(executionId)}/cancel`,
        idempotent: true,
      }, base, { "x-access-token": token })).data as AgentboxExecution);
  }

  async uploadFile(id: string, path: string, content: Uint8Array): Promise<unknown> {
    validateSandboxPath(path);
    const { body, contentType } = multipart(path, content);
    return this.#data(id, async (base, token) => {
      const res = await this.#send({
        method: "POST",
        path: "/files",
        query: { path },
        body,
        contentType,
        idempotent: true,
        timeoutMs: Math.max(this.#timeoutMs, 120_000),
      }, base, { "x-access-token": token });
      // A 200 with an empty array means the file part was dropped, so check it landed.
      const text = await res.text();
      let entries: unknown = null;
      try {
        entries = text ? JSON.parse(text) : null;
      } catch {
        entries = null;
      }
      if (!Array.isArray(entries) || entries.length === 0) {
        throw new AgentboxError(502, "Agentbox accepted no file part", "invalid_response");
      }
      return entries;
    });
  }

  /** Throws 413 `file_too_large` past `maxBytes` instead of buffering it. */
  async downloadFile(id: string, path: string, options: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
    validateSandboxPath(path);
    return this.#data(id, async (base, token) => {
      const res = await this.#send({
        method: "GET",
        path: "/files",
        query: { path },
        idempotent: true,
        signal: options.signal,
        timeoutMs: Math.max(this.#timeoutMs, 120_000),
      }, base, { "x-access-token": token });
      const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
      // Content-Length is an optional capability in v2; enforce the cap on the bytes either way.
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new AgentboxError(413, "file is larger than the adapter allows", "file_too_large");
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > maxBytes) throw new AgentboxError(413, "file is larger than the adapter allows", "file_too_large");
      return bytes;
    });
  }
}
