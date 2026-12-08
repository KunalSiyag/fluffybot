// In-memory instabox for tests, served through an injected fetch. Shapes, required headers and refusals follow
// https://api.instabox.sh/v1/openapi.json as read on 2026-12-09; a body key the API does not have is refused, as there.
import { randomBytes } from "node:crypto";

export const FAKE_INSTABOX_BASE = "http://instabox.fake";

export interface FakeMachine {
  id: string;
  name: string;
  state: string;
  metadata: Record<string, string>;
  runtime: { ready: boolean };
  cooldownUntil: string | null;
  templateId: string;
  body: Record<string, unknown>;
  desktop: { installed: boolean; running: boolean };
  /** Reads (a GET or a list) left before a transitional state settles (creating/resuming/starting→running, suspending→suspended, deleting→gone). */
  settleAfter: number;
}

export interface FakeExecOutcome {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
}

export interface FakeCall {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
}

const CREATE_FIELDS = new Set([
  "acceptMinimumLease", "archiveSeconds", "autoSuspendAfterSeconds", "deleteAfterSeconds", "desiredState", "directSecrets", "env",
  "envSecrets", "failFast", "gpu", "guestUser", "identities", "imageId", "maxRunMinutes", "memMiB", "metadata", "model", "name",
  "networkPolicy", "orgId", "persistentDiskGiB", "pool", "queue", "rootDiskGiB", "secrets", "snapshotId", "templateId",
  "templateVersion", "vault", "vcpus",
]);
const PATCH_FIELDS = new Set(["apply", "autoSuspendAfterSeconds", "cancelScheduled", "maxRunMinutes", "memMiB", "metadata", "name", "networkPolicy", "persistentDiskGiB", "rootDiskGiB", "vault", "vcpus"]);
const EXEC_FIELDS = new Set(["argv", "cmd", "cwd", "envs", "historyCommand", "noHistory", "secretEnvs", "stdin", "timeoutSeconds"]);
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const METADATA_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export function createFakeInstabox(options: { apiKey?: string; maxMachines?: number } = {}) {
  const apiKey = options.apiKey ?? "ibk_fake-instabox-test-key";
  const machines = new Map<string, FakeMachine>();
  const files = new Map<string, Buffer>();
  const calls: FakeCall[] = [];
  const idempotency = new Map<string, { request: string; response: unknown }>();
  /** `METHOD /path` → {status, code} answers to give before behaving normally. */
  const failures = new Map<string, Array<{ status: number; code: string }>>();

  const state = {
    apiKey,
    machines,
    files,
    calls,
    /** Machines the account may hold in any state (the free plan: 1). */
    maxMachines: options.maxMachines ?? 500,
    createSettleAfter: 0,
    suspendSettleAfter: 0,
    resumeSettleAfter: 0,
    desktopInstalled: true,
    exec: (_cmd: string, _envs: Record<string, string>): FakeExecOutcome => ({ exitCode: 0, stdout: "", stderr: "" }),
    failNext(key: string, status: number, code: string) {
      failures.set(key, [...(failures.get(key) ?? []), { status, code }]);
    },
    callsTo(method: string, pattern: RegExp) {
      return calls.filter((call) => call.method === method && pattern.test(call.path));
    },
    machineNamed(name: string) {
      return [...machines.values()].find((machine) => machine.name === name);
    },
  };

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const error = (status: number, code: string, message: string, retryable = false) =>
    json(status, { error: { code, message, requestId: `req_${randomBytes(4).toString("hex")}`, retryable, operationId: null } });

  const newId = () => `m_${Array.from(randomBytes(26), (byte) => BASE32[byte % 32]).join("")}`;
  const operation = (machine: FakeMachine, type: string) => ({
    id: `op_${randomBytes(8).toString("hex")}`, machineId: machine.id, type, state: "queued", error: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  const view = (machine: FakeMachine) => ({
    id: machine.id, name: machine.name, state: machine.state, desiredState: machine.state, metadata: { ...machine.metadata },
    runtime: { ...machine.runtime }, cooldownUntil: machine.cooldownUntil, template: { id: machine.templateId },
    autoSuspendAfterSeconds: 1800, maxRunMinutes: 120,
  });

  function settle(machine: FakeMachine): void {
    if (machine.settleAfter > 0) {
      machine.settleAfter -= 1;
      return;
    }
    if (["creating", "starting", "resuming"].includes(machine.state)) {
      machine.state = "running";
      machine.runtime.ready = true;
    } else if (machine.state === "suspending") machine.state = "suspended";
    else if (machine.state === "stopping") machine.state = "stopped";
    else if (machine.state === "deleting") machines.delete(machine.id);
  }

  function find(idOrName: string): FakeMachine | undefined {
    return machines.get(idOrName) ?? state.machineNamed(idOrName);
  }

  function validMetadata(value: unknown): value is Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entries = Object.entries(value);
    return entries.length <= 32 && entries.every(([key, item]) => METADATA_KEY.test(key) && typeof item === "string" && item.length <= 512);
  }

  function unknownField(body: Record<string, unknown>, allowed: Set<string>): string | null {
    return Object.keys(body).find((key) => !allowed.has(key)) ?? null;
  }

  async function handle(method: string, url: URL, headers: Headers, raw: Buffer): Promise<Response> {
    const path = url.pathname;
    const contentType = headers.get("content-type") ?? "";
    let body: unknown = raw;
    if (contentType.includes("application/json") && raw.length) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return error(400, "bad_request", "invalid JSON");
      }
    }
    calls.push({ method, path, query: url.searchParams, headers, body });
    if (headers.get("authorization") !== `Bearer ${apiKey}`) return error(401, "invalid_key", "invalid API key");
    const failure = failures.get(`${method} ${path}`)?.shift();
    if (failure) return error(failure.status, failure.code, `injected ${failure.code}`, failure.status >= 500);

    const mutation = (method === "POST" && /^\/v1\/machines(\/[^/]+\/(suspend|resume|start))?$/.test(path)) || method === "PATCH" || method === "DELETE";
    const key = headers.get("idempotency-key");
    if (mutation && !key) return error(400, "bad_request", "missing Idempotency-Key");
    const requestId = `${method} ${path} ${raw.toString("utf8")}`;
    if (mutation && key) {
      const previous = idempotency.get(key);
      if (previous && previous.request !== requestId) return error(409, "idempotency_conflict", "key reused for a different request");
      if (previous) return json(202, previous.response);
    }
    const record = (status: number, response: unknown) => {
      if (key) idempotency.set(key, { request: requestId, response });
      return json(status, response);
    };
    const fields = (body && typeof body === "object" && !Buffer.isBuffer(body) ? body : {}) as Record<string, unknown>;

    if (path === "/v1/machines" && method === "GET") {
      for (const machine of machines.values()) settle(machine);
      const filters = url.searchParams.getAll("metadata").map((term) => [term.slice(0, term.indexOf(":")), term.slice(term.indexOf(":") + 1)]);
      const matching = [...machines.values()].filter((machine) => filters.every(([name, value]) => machine.metadata[name] === value));
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const start = Number(url.searchParams.get("cursor") ?? 0);
      const page = matching.slice(start, start + limit);
      return json(200, { machines: page.map(view), nextCursor: start + limit < matching.length ? String(start + limit) : null });
    }
    if (path === "/v1/machines" && method === "POST") {
      const unknown = unknownField(fields, CREATE_FIELDS);
      if (unknown) return error(400, "unknown_field", `unknown field ${unknown}`);
      const name = typeof fields.name === "string" ? fields.name.toLowerCase() : `box-${randomBytes(4).toString("hex")}`;
      if (!NAME.test(name)) return error(400, "bad_request", "invalid name");
      if (fields.metadata !== undefined && !validMetadata(fields.metadata)) return error(400, "bad_request", "invalid metadata");
      if (fields.templateId && fields.snapshotId) return error(400, "bad_request", "at most one of templateId and snapshotId");
      if (state.machineNamed(name)) return error(409, "operation_conflict", "name already used");
      if (machines.size >= state.maxMachines) return error(429, "quota_exceeded", `your plan allows ${state.maxMachines} sandbox`);
      const machine: FakeMachine = {
        id: newId(), name, state: "creating", metadata: { ...(fields.metadata as Record<string, string> | undefined) }, runtime: { ready: false },
        cooldownUntil: null, templateId: typeof fields.templateId === "string" ? fields.templateId : "agent-browser", body: fields,
        desktop: { installed: state.desktopInstalled, running: false }, settleAfter: state.createSettleAfter,
      };
      machines.set(machine.id, machine);
      return record(202, operation(machine, "create"));
    }

    const match = /^\/v1\/machines\/([^/]+)(\/.*)?$/.exec(path);
    if (!match) return error(404, "not_found", "no such route");
    const machine = find(decodeURIComponent(match[1]));
    if (!machine) return error(404, "not_found", "no such sandbox");
    const action = match[2] ?? "";
    const running = () => machine.state === "running";

    switch (`${method} ${action}`) {
      case "GET ": {
        settle(machine);
        if (!machines.has(machine.id)) return error(404, "not_found", "no such sandbox");
        return json(200, view(machine));
      }
      case "PATCH ": {
        const unknown = unknownField(fields, PATCH_FIELDS);
        if (unknown) return error(400, "unknown_field", `unknown field ${unknown}`);
        if (fields.metadata !== undefined && !validMetadata(fields.metadata)) return error(400, "bad_request", "invalid metadata");
        if (fields.metadata) machine.metadata = { ...(fields.metadata as Record<string, string>) };
        if (typeof fields.name === "string") machine.name = fields.name.toLowerCase();
        return record(200, view(machine));
      }
      case "DELETE ": {
        const confirm = headers.get("x-confirm-delete");
        if (confirm !== machine.id && confirm !== machine.name) return error(409, "delete_confirmation_required", "send X-Confirm-Delete");
        machine.state = "deleting";
        machine.settleAfter = 0;
        return record(202, operation(machine, "delete"));
      }
      case "POST /suspend":
        if (!running()) return error(409, "operation_conflict", `cannot suspend a ${machine.state} sandbox`);
        machine.state = "suspending";
        machine.settleAfter = state.suspendSettleAfter;
        return record(202, operation(machine, "suspend"));
      case "POST /resume":
      case "POST /start": {
        if (machine.cooldownUntil && Date.parse(machine.cooldownUntil) > Date.now()) {
          return error(409, "machine_cooldown", `this sandbox can start again at ${machine.cooldownUntil}`);
        }
        const from = action === "/resume" ? "suspended" : "stopped";
        if (machine.state !== from && !(action === "/start" && machine.state === "suspended")) {
          return error(409, "operation_conflict", `cannot ${action.slice(1)} a ${machine.state} sandbox`);
        }
        if (machine.state === "stopped") machine.desktop.running = false;
        machine.state = action === "/resume" ? "resuming" : "starting";
        machine.runtime.ready = false;
        machine.settleAfter = state.resumeSettleAfter;
        return record(202, operation(machine, action.slice(1)));
      }
      case "POST /exec": {
        const unknown = unknownField(fields, EXEC_FIELDS);
        if (unknown) return error(400, "unknown_field", `unknown field ${unknown}`);
        if (typeof fields.cmd !== "string" || !fields.cmd) return error(400, "bad_request", "cmd is required");
        const timeout = fields.timeoutSeconds ?? 60;
        if (typeof timeout !== "number" || timeout < 1 || timeout > 600) return error(400, "bad_request", "timeoutSeconds must be 1-600");
        if (!running()) return error(409, "machine_not_running", `the sandbox is ${machine.state}`);
        const outcome = state.exec(fields.cmd, (fields.envs ?? {}) as Record<string, string>);
        const timedOut = outcome.timedOut === true;
        return json(200, {
          stdout: outcome.stdout ?? "", stderr: outcome.stderr ?? "", exitCode: timedOut ? 124 : outcome.exitCode ?? 0, timedOut, truncated: false,
        });
      }
      case "GET /files/content": {
        if (!running()) return error(409, "machine_not_running", `the sandbox is ${machine.state}`);
        const bytes = files.get(`${machine.id}:${url.searchParams.get("path")}`);
        if (!bytes) return error(404, "not_found", "no such file");
        return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) } });
      }
      case "PUT /files": {
        if (!running()) return error(409, "machine_not_running", `the sandbox is ${machine.state}`);
        const target = url.searchParams.get("path") ?? "";
        if (!target.startsWith("/")) return error(400, "bad_request", "path must be absolute");
        const created = !files.has(`${machine.id}:${target}`);
        files.set(`${machine.id}:${target}`, raw);
        return json(created ? 201 : 200, { path: target, size: raw.length, sha256: "", mode: "0644", created });
      }
      case "POST /desktop": {
        if (!running()) return error(409, "machine_not_running", `the sandbox is ${machine.state}`);
        const desktopAction = fields.action ?? "status";
        if (desktopAction === "install") machine.desktop.installed = true;
        if (desktopAction === "start" && machine.desktop.installed) machine.desktop.running = true;
        return json(200, { installed: machine.desktop.installed, installing: false, running: machine.desktop.running, failed: false, agentPausable: true });
      }
      case "POST /desktop/stream": {
        const unknown = unknownField(fields, new Set(["ttlSeconds", "viewOnly"]));
        if (unknown) return error(400, "unknown_field", `unknown field ${unknown}`);
        const ttl = Number(fields.ttlSeconds ?? 3600);
        if (ttl < 60 || ttl > 86_400) return error(400, "bad_request", "ttlSeconds must be 60-86400");
        const mode = fields.viewOnly === false ? "control" : "view";
        return json(200, { url: `https://dashboard.instabox.fake/desktop/${machine.id}#${mode}`, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() });
      }
      default:
        return error(404, "not_found", "no such route");
    }
  }

  const fakeFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const raw = init.body instanceof Uint8Array ? Buffer.from(init.body) : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.alloc(0);
    init.signal?.throwIfAborted();
    return handle(method, url, headers, raw);
  }) as typeof fetch;

  return Object.assign(state, { fetch: fakeFetch });
}
