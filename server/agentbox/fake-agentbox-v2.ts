// In-memory GMI Sandbox API v2 for tests, served through an injected fetch: the control plane on
// FAKE_V2_BASE and one data-plane host per sandbox (https://{sandbox_key}.{domain}). Wire shapes
// follow docs/fluffybot/sandbox-v2-api.md.
export const FAKE_V2_BASE = "http://agentbox.fake/v2";
export const FAKE_V2_DOMAIN = "us-central-iowa16.gmicloud.fake";

export interface FakeV2Sandbox {
  id: string;
  sandbox_key: string;
  domain: string;
  template_id: string;
  idc_name: string;
  state: string;
  metadata: Record<string, string>;
  token: string;
  trafficToken: string;
  timeout: number | null;
  autoPause: boolean;
  secure: boolean;
  /** GETs left before a transitional state settles (provisioning→running, pausing→paused, resuming→running). */
  settleAfter: number;
  /** The snapshot it was launched from; that snapshot cannot be deleted while this sandbox is active. */
  snapshotId?: string;
  endAt?: string;
}

export interface FakeV2Snapshot {
  snapshot_id: string;
  idc_name: string;
  status: string;
  source_sandbox_id: string;
  metadata: Record<string, string>;
  created_at: string;
  /** Copy of the source sandbox's files at capture time. */
  files: Map<string, Buffer>;
  /** GETs left in `creating`. */
  settleAfter: number;
}

export interface FakeV2CommandOutcome {
  /** Polls that still answer `running`; 0 finishes inside the synchronous wait. */
  polls?: number;
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  /** Never finishes on its own. */
  hang?: boolean;
}

interface FakeV2Execution {
  id: string;
  sandboxId: string;
  command: string;
  pollsLeft: number;
  outcome: FakeV2CommandOutcome;
  cancelled: boolean;
}

export interface FakeV2Call {
  method: string;
  /** `control` or the sandbox id a data-plane call went to. */
  plane: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  authorization: string | null;
  accessToken: string | null;
  idempotencyKey: string | null;
}

export function createFakeAgentboxV2(options: { apiKey?: string; template?: string; idc?: string } = {}) {
  const apiKey = options.apiKey ?? "agentbox-v2-test-key";
  const templateName = options.template ?? "fluffybot-desktop";
  const registered: Array<{ id: string; name: string; status: string; latest_build_status: string; idempotencyKey: string }> = [];
  const idc = options.idc ?? "us-central-iowa16";
  const template = {
    id: "e62d6524-fe4d-43dd-a0e1-d745f6694506",
    status: "ready",
    name: templateName,
    idc_name: idc,
    source_type: "image",
    resources: { type: "preset", product: "gmi.sandbox.small" },
    current_build_id: "bld-1",
    latest_build_id: "bld-1",
    latest_build_status: "ready",
    created_at: "2026-11-04T00:00:00Z",
    updated_at: "2026-11-04T00:00:00Z",
  };
  const sandboxes = new Map<string, FakeV2Sandbox>();
  const executions = new Map<string, FakeV2Execution>();
  const files = new Map<string, Buffer>();
  const snapshots = new Map<string, FakeV2Snapshot>();
  const shellPolls = new Map<string, number>();
  const calls: FakeV2Call[] = [];
  /** create Idempotency-Key → {body, id}; replay returns the first sandbox. */
  const launchKeys = new Map<string, { body: string; id: string }>();
  /** exec Idempotency-Key → execution id. */
  const execKeys = new Map<string, string>();
  /** `METHOD /path` → statuses to answer with before behaving normally. */
  const failures = new Map<string, number[]>();
  let nextSandbox = 1;
  let nextExecution = 1;
  let nextSnapshot = 1;

  const state = {
    template,
    sandboxes,
    files,
    snapshots,
    calls,
    /** GETs a new snapshot stays `creating`. */
    snapshotSettleAfter: 0,
    /** GETs a new sandbox stays `provisioning`; 0 means it is `running` on the first read. */
    launchSettleAfter: 0,
    pauseSettleAfter: 0,
    resumeSettleAfter: 0,
    /** POST /shell answers 202 (still creating) this many times per session first. */
    shellCreatingPolls: 1,
    shellsClosed: 0,
    exec: (_command: string): FakeV2CommandOutcome => ({ exit_code: 0, stdout: "", stderr: "" }),
    failNext(key: string, ...statuses: number[]) {
      failures.set(key, [...(failures.get(key) ?? []), ...statuses]);
    },
    callsTo(method: string, pattern: RegExp) {
      return calls.filter((call) => call.method === method && pattern.test(call.path));
    },
    /** GMI reclaiming a sandbox, as it does to a paused one after the retention window. */
    reclaim(id: string) {
      const sandbox = sandboxes.get(id);
      if (sandbox) sandbox.state = "deleted";
    },
    /** Simulates connect re-signing the data-plane token, so the old one starts failing. */
    rotateToken(id: string) {
      const sandbox = sandboxes.get(id);
      if (sandbox) sandbox.token = `${sandbox.token}.r`;
    },
  };

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const error = (status: number, code: string, message: string) =>
    json(status, { code, message, request_id: "req-fake" });
  const envelope = (data: unknown) => ({ request_id: "req-fake", data });

  function settle(sandbox: FakeV2Sandbox): void {
    if (sandbox.settleAfter > 0) {
      sandbox.settleAfter -= 1;
      return;
    }
    if (sandbox.state === "provisioning" || sandbox.state === "resuming") sandbox.state = "running";
    else if (sandbox.state === "pausing") sandbox.state = "paused";
  }

  function summary(sandbox: FakeV2Sandbox) {
    return {
      id: sandbox.id,
      sandbox_key: sandbox.sandbox_key,
      template_id: sandbox.template_id,
      idc_name: sandbox.idc_name,
      state: sandbox.state,
      metadata: sandbox.metadata,
      created_at: "2026-11-04T00:00:00Z",
      running_at: sandbox.state === "running" ? "2026-11-04T00:00:01Z" : "",
    };
  }

  function detail(sandbox: FakeV2Sandbox) {
    return {
      ...summary(sandbox),
      domain: sandbox.domain,
      end_at: sandbox.endAt ?? "2026-11-05T00:00:00Z",
      lifecycle: { auto_resume: false, on_timeout: sandbox.autoPause ? "pause" : "kill" },
    };
  }

  function finished(execution: FakeV2Execution, sandbox: FakeV2Sandbox) {
    const base = {
      request_id: "req-fake",
      execution_id: execution.id,
      sandbox_id: sandbox.sandbox_key,
      stdout_truncated: false,
      stderr_truncated: false,
      started_at: "2026-11-04T00:00:01Z",
      completed_at: "2026-11-04T00:00:02Z",
    };
    if (execution.cancelled) return { ...base, status: "cancelled", exit_code: null, stdout: "", stderr: "" };
    const code = execution.outcome.exit_code ?? 0;
    return {
      ...base,
      status: code === 0 ? "succeeded" : "failed",
      exit_code: code,
      stdout: execution.outcome.stdout ?? "",
      stderr: execution.outcome.stderr ?? "",
    };
  }

  function multipartContent(body: Buffer): Buffer {
    const start = body.indexOf("\r\n\r\n") + 4;
    const end = body.lastIndexOf("\r\n--");
    return body.subarray(start, end);
  }

  function dataPlane(sandbox: FakeV2Sandbox, method: string, path: string, url: URL, raw: Buffer, body: unknown, accessToken: string | null, idempotencyKey: string | null): Response {
    if (accessToken !== sandbox.token) return error(401, "Auth.Unauthorized", "invalid sandbox access token");
    if (sandbox.state !== "running") return error(409, "Execution.RuntimeNotRunning", "the sandbox is not running");
    if (method === "POST" && path === "/executions") {
      const wait = url.searchParams.get("wait");
      if (wait !== null && wait !== "true" && wait !== "false") return error(400, "Execution.InvalidRequest", "wait must be true or false");
      const waitTimeout = url.searchParams.get("wait_timeout_seconds");
      if (waitTimeout !== null && wait !== "true") return error(400, "Execution.InvalidRequest", "wait_timeout_seconds needs wait=true");
      const request = body as { action?: string; parameters?: { command?: string } };
      if (request?.action !== "exec" || typeof request.parameters?.command !== "string" || !request.parameters.command) {
        return error(400, "Execution.InvalidRequest", "action=exec with a command is required");
      }
      if (idempotencyKey) {
        const seen = execKeys.get(idempotencyKey);
        if (seen) {
          const execution = executions.get(seen);
          if (execution) {
            return execution.pollsLeft > 0 || execution.outcome.hang
              ? json(202, { request_id: "req-fake", execution_id: execution.id, sandbox_id: sandbox.sandbox_key, status: "running" })
              : json(200, finished(execution, sandbox));
          }
        }
      }
      const outcome = state.exec(request.parameters.command);
      const execution: FakeV2Execution = {
        id: `00000000-0000-4000-8000-${String(nextExecution++).padStart(12, "0")}`,
        sandboxId: sandbox.id,
        command: request.parameters.command,
        pollsLeft: outcome.polls ?? 0,
        outcome,
        cancelled: false,
      };
      executions.set(execution.id, execution);
      if (idempotencyKey) execKeys.set(idempotencyKey, execution.id);
      if (wait === "true" && !outcome.hang && execution.pollsLeft === 0) return json(200, finished(execution, sandbox));
      return json(202, { request_id: "req-fake", execution_id: execution.id, sandbox_id: sandbox.sandbox_key, status: "running" });
    }
    const executionMatch = /^\/executions\/([^/]+)(\/cancel)?$/.exec(path);
    if (executionMatch) {
      const execution = executions.get(executionMatch[1]);
      if (!execution || execution.sandboxId !== sandbox.id) return error(404, "Execution.NotFound", "execution not found");
      if (method === "POST" && executionMatch[2]) {
        if (raw.length) return error(400, "Execution.InvalidRequest", "cancel takes no body");
        execution.cancelled = true;
        return json(202, { request_id: "req-fake", execution_id: execution.id, sandbox_id: sandbox.sandbox_key, status: "cancelling" });
      }
      if (method === "GET" && !executionMatch[2]) {
        if (execution.cancelled) return json(200, finished(execution, sandbox));
        if (execution.outcome.hang) {
          return json(200, { request_id: "req-fake", execution_id: execution.id, sandbox_id: sandbox.sandbox_key, status: "running", exit_code: null, stdout: null, stderr: null, stdout_truncated: null, stderr_truncated: null, started_at: null, completed_at: null });
        }
        if (execution.pollsLeft > 0) {
          execution.pollsLeft -= 1;
          return json(200, { request_id: "req-fake", execution_id: execution.id, sandbox_id: sandbox.sandbox_key, status: "running", exit_code: null, stdout: null, stderr: null, stdout_truncated: null, stderr_truncated: null, started_at: null, completed_at: null });
        }
        return json(200, finished(execution, sandbox));
      }
    }
    if (method === "POST" && path === "/shell") {
      const polls = shellPolls.get(sandbox.id) ?? state.shellCreatingPolls;
      if (polls > 0) {
        shellPolls.set(sandbox.id, polls - 1);
        return json(202, { request_id: "req-fake", sandbox_key: sandbox.sandbox_key, status: "creating" });
      }
      return json(200, { request_id: "req-fake", sandbox_key: sandbox.sandbox_key, status: "ready", connect_url: "/shell/connect" });
    }
    if (method === "POST" && path === "/shell/control") {
      if ((body as { action?: string })?.action !== "close") return error(400, "Shell.InvalidRequest", "unknown action");
      shellPolls.delete(sandbox.id);
      state.shellsClosed += 1;
      return json(200, { request_id: "req-fake", status: "closed" });
    }
    if (path === "/files") {
      const filePath = url.searchParams.get("path") ?? "";
      if (method === "GET") {
        const content = files.get(`${sandbox.id}:${filePath}`);
        if (!content) return error(404, "Resource.NotFound", "file not found");
        return new Response(new Uint8Array(content), {
          status: 200,
          headers: { "content-type": "application/octet-stream", "content-length": String(content.length), "accept-ranges": "bytes" },
        });
      }
      if (method === "POST") {
        files.set(`${sandbox.id}:${filePath}`, multipartContent(raw));
        return json(200, [{ path: filePath, name: filePath.split("/").pop(), type: "file" }]);
      }
    }
    return error(404, "not_found", `unexpected data-plane ${method} ${path}`);
  }

  async function fakeFetch(input: string, init: RequestInit = {}): Promise<Response> {
    init.signal?.throwIfAborted();
    const url = new URL(input);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const raw = init.body === undefined || init.body === null
      ? Buffer.alloc(0)
      : Buffer.from(init.body as string | Uint8Array);
    let body: unknown = null;
    if ((headers.get("content-type") ?? "").includes("application/json") && raw.length) body = JSON.parse(raw.toString("utf8"));

    if (url.hostname !== "agentbox.fake") {
      const sandbox = [...sandboxes.values()].find((candidate) => url.hostname === `${candidate.sandbox_key}.${candidate.domain}`);
      if (!sandbox) return error(404, "not_found", "unknown data-plane host");
      calls.push({
        method, plane: sandbox.id, path: url.pathname, query: Object.fromEntries(url.searchParams), body,
        authorization: headers.get("authorization"), accessToken: headers.get("x-access-token"), idempotencyKey: headers.get("idempotency-key"),
      });
      const queued = failures.get(`${method} ${url.pathname}`);
      if (queued?.length) {
        const status = queued.shift() as number;
        return error(status, status === 429 ? "RateLimit.Exceeded" : "System.Internal", `injected ${status}`);
      }
      return dataPlane(sandbox, method, url.pathname, url, raw, body, headers.get("x-access-token"), headers.get("idempotency-key"));
    }

    const path = url.pathname.slice("/v2".length);
    calls.push({
      method, plane: "control", path, query: Object.fromEntries(url.searchParams), body,
      authorization: headers.get("authorization"), accessToken: null, idempotencyKey: headers.get("idempotency-key"),
    });
    if (headers.get("authorization") !== `Bearer ${apiKey}`) return json(401, { group: "api-key", message: "Invalid API key." });
    const failureKey = `${method} ${path.replace(/\/(sb|tpl)-\d+|\/[0-9a-f-]{36}/g, "/:id")}`;
    const queued = failures.get(failureKey);
    if (queued?.length) {
      const status = queued.shift() as number;
      return error(status, status === 429 ? "RateLimit.Exceeded" : "System.Internal", `injected ${status}`);
    }

    if (method === "GET" && path === "/templates") {
      const name = url.searchParams.get("name");
      const items = [template, ...registered].filter((item) => !name || item.name === name);
      return json(200, { request_id: "req-fake", total: items.length, page: 1, page_size: 100, items });
    }
    if (method === "POST" && path === "/templates") {
      const request = body as Record<string, unknown>;
      const key = headers.get("idempotency-key");
      if (!key) return error(400, "Parameter.Invalid", "Idempotency-Key is required");
      const again = registered.find((item) => item.idempotencyKey === key);
      const created = again ?? { id: `tpl-${registered.length + 2}`, name: String(request.name), status: "building", latest_build_status: "building", idempotencyKey: key };
      if (!again) registered.push(created);
      return json(201, envelope({ id: created.id, build_id: `build-${created.id}`, status: created.status }));
    }
    if (method === "GET" && path === `/templates/${template.id}`) return json(200, envelope(template));

    if (method === "POST" && path === "/sandboxes") {
      const request = body as Record<string, unknown>;
      const key = headers.get("idempotency-key");
      const bodyText = JSON.stringify(request);
      if (key) {
        const seen = launchKeys.get(key);
        if (seen) {
          if (seen.body !== bodyText) return error(400, "Sandbox.IdempotentParameterMismatch", "same key, different parameters");
          const sandbox = sandboxes.get(seen.id);
          if (!sandbox) return error(409, "Sandbox.IdempotentKeyConsumed", "the sandbox this key created is gone");
          return json(201, envelope({
            id: sandbox.id, sandbox_key: sandbox.sandbox_key, template_id: sandbox.template_id,
            domain: sandbox.domain, sandbox_access_token: sandbox.token, traffic_access_token: sandbox.trafficToken,
          }), { "idempotency-replayed": "true" });
        }
      }
      if (!request.template_id && !request.snapshot_id) return error(400, "Parameter.Invalid", "template_id or snapshot_id is required");
      let source: FakeV2Snapshot | undefined;
      if (typeof request.snapshot_id === "string") {
        source = snapshots.get(request.snapshot_id);
        // The live organization has no default IDC, so a snapshot launch must name one.
        if (!request.idc_name) return error(400, "Parameter.Invalid", "idc_name is required: no default IDC is configured for this organization");
        if (!source || source.status !== "ready") return error(409, "Snapshot.NotReady", "the snapshot is not ready");
      }
      if (typeof request.template_id === "string" && ![template.id, template.name].includes(request.template_id)) {
        return error(400, "Parameter.Invalid", "template not found");
      }
      if (request.idc_name && request.idc_name !== idc) return error(400, "Parameter.Invalid", "template not found in this IDC");
      const n = nextSandbox++;
      const sandbox: FakeV2Sandbox = {
        id: `sb-${n}`,
        sandbox_key: `i${String(n).padStart(20, "0")}`,
        domain: FAKE_V2_DOMAIN,
        template_id: template.id,
        idc_name: idc,
        state: "provisioning",
        metadata: (request.metadata ?? {}) as Record<string, string>,
        token: `sbt-${n}`,
        trafficToken: request.secure ? `tft-${n}` : "",
        timeout: typeof request.timeout === "number" ? request.timeout : 300,
        autoPause: request.auto_pause === true,
        secure: request.secure === true,
        settleAfter: state.launchSettleAfter,
        ...(source ? { snapshotId: source.snapshot_id } : {}),
      };
      sandboxes.set(sandbox.id, sandbox);
      for (const [path, content] of source?.files ?? []) files.set(`${sandbox.id}:${path}`, Buffer.from(content));
      if (key) launchKeys.set(key, { body: bodyText, id: sandbox.id });
      return json(201, envelope({
        id: sandbox.id, sandbox_key: sandbox.sandbox_key, template_id: sandbox.template_id,
        domain: sandbox.domain, sandbox_access_token: sandbox.token, traffic_access_token: sandbox.trafficToken,
      }));
    }
    if (method === "GET" && path === "/sandboxes") {
      const states = url.searchParams.get("state")?.split(",") ?? null;
      const filters = [...url.searchParams].flatMap(([key, value]) => {
        const name = /^metadata\[(.+)\]$/.exec(key)?.[1];
        return name ? [[name, value] as const] : [];
      });
      const page = Number(url.searchParams.get("page") ?? 1);
      const pageSize = Number(url.searchParams.get("page_size") ?? 20);
      for (const sandbox of sandboxes.values()) settle(sandbox);
      const all = [...sandboxes.values()].filter((sandbox) =>
        (states ? states.includes(sandbox.state) : !["deleting", "deleted"].includes(sandbox.state))
        && filters.every(([key, value]) => sandbox.metadata[key] === value));
      return json(200, { request_id: "req-fake", items: all.slice((page - 1) * pageSize, page * pageSize).map(summary), total: all.length, page, page_size: pageSize });
    }
    const snapshotView = (snapshot: FakeV2Snapshot) => ({
      snapshot_id: snapshot.snapshot_id, idc_name: snapshot.idc_name, name: "", status: snapshot.status,
      source_sandbox_id: snapshot.source_sandbox_id, source_template_id: template.id, metadata: snapshot.metadata,
      created_at: snapshot.created_at, updated_at: snapshot.created_at,
    });
    if (method === "POST" && path === "/snapshots") {
      const request = body as { sandbox_id?: string; metadata?: Record<string, string> };
      const sandbox = sandboxes.get(request?.sandbox_id ?? "");
      if (!sandbox) return error(404, "Resource.NotFound", "sandbox not found");
      if (sandbox.state !== "running") return error(409, "Snapshot.SourceNotRunning", "the source sandbox is not running");
      const n = nextSnapshot++;
      const snapshot: FakeV2Snapshot = {
        snapshot_id: `5a000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
        idc_name: sandbox.idc_name,
        status: "creating",
        source_sandbox_id: sandbox.id,
        metadata: request.metadata ?? {},
        created_at: new Date(Date.UTC(2026, 10, 4, 0, 0, n)).toISOString(),
        files: new Map([...files].filter(([key]) => key.startsWith(`${sandbox.id}:`)).map(([key, value]) => [key.slice(sandbox.id.length + 1), Buffer.from(value)])),
        settleAfter: state.snapshotSettleAfter,
      };
      if (snapshot.settleAfter === 0) snapshot.status = "ready";
      snapshots.set(snapshot.snapshot_id, snapshot);
      return json(201, envelope(snapshotView(snapshot)));
    }
    if (method === "GET" && path === "/snapshots") {
      const page = Number(url.searchParams.get("page") ?? 1);
      const pageSize = Number(url.searchParams.get("page_size") ?? 20);
      const all = [...snapshots.values()];
      return json(200, { request_id: "req-fake", items: all.slice((page - 1) * pageSize, page * pageSize).map(snapshotView), total: all.length, page, page_size: pageSize });
    }
    const snapshotMatch = /^\/snapshots\/([^/]+)$/.exec(path);
    if (snapshotMatch) {
      const snapshot = snapshots.get(snapshotMatch[1]);
      if (!snapshot) return error(404, "Resource.NotFound", "snapshot not found");
      if (method === "GET") {
        if (snapshot.status === "creating" && --snapshot.settleAfter <= 0) snapshot.status = "ready";
        return json(200, envelope(snapshotView(snapshot)));
      }
      if (method === "DELETE") {
        const active = [...sandboxes.values()].some((sandbox) => sandbox.snapshotId === snapshot.snapshot_id && !["deleting", "deleted"].includes(sandbox.state));
        if (active) return error(409, "Resource.StateConflict", "a sandbox launched from this snapshot is still active");
        snapshots.delete(snapshot.snapshot_id);
        return json(202, envelope({ ...snapshotView(snapshot), status: "deleting" }));
      }
    }
    const sandboxMatch = /^\/sandboxes\/([^/]+)(?:\/(connect|pause|resume|timeout))?$/.exec(path);
    if (sandboxMatch) {
      const sandbox = sandboxes.get(sandboxMatch[1]);
      if (!sandbox) return error(404, "Resource.NotFound", "sandbox not found");
      const action = sandboxMatch[2] ?? "";
      if (method === "GET" && !action) {
        settle(sandbox);
        return json(200, envelope(detail(sandbox)));
      }
      if (["deleting", "deleted"].includes(sandbox.state) && action !== "") return error(404, "Resource.NotFound", "sandbox is deleted");
      if (method === "DELETE" && !action) {
        sandbox.state = "deleted";
        return json(200, envelope({ id: sandbox.id, state: "deleted" }));
      }
      if (method === "PATCH" && !action) {
        if (sandbox.state === "deleted") return error(404, "Resource.NotFound", "sandbox is deleted");
        const request = body as { metadata?: Record<string, string> };
        sandbox.metadata = request.metadata ?? {};
        return json(200, envelope(detail(sandbox)));
      }
      if (method === "POST" && action === "connect") {
        if (sandbox.state === "provisioning" || sandbox.state === "failed") return error(404, "Resource.NotFound", "sandbox not found");
        if (sandbox.state !== "running") return error(409, "Resource.StateConflict", `sandbox is ${sandbox.state}`);
        return json(200, envelope({
          id: sandbox.id, sandbox_key: sandbox.sandbox_key, template_id: sandbox.template_id,
          domain: sandbox.domain, sandbox_access_token: sandbox.token, traffic_access_token: sandbox.trafficToken,
          end_at: "2026-11-05T00:00:00Z",
        }));
      }
      if (method === "POST" && action === "pause") {
        if (sandbox.state !== "running") return error(409, "Resource.StateConflict", "only a running sandbox can be paused");
        sandbox.state = "pausing";
        sandbox.settleAfter = state.pauseSettleAfter;
        return json(202, envelope({ id: sandbox.id, state: "pausing" }));
      }
      if (method === "POST" && action === "resume") {
        if (sandbox.state !== "paused") return error(409, "Resource.StateConflict", "only a paused sandbox can be resumed");
        sandbox.state = "resuming";
        sandbox.settleAfter = state.resumeSettleAfter;
        return json(202, envelope({ id: sandbox.id, state: "resuming" }));
      }
    }
    return error(404, "not_found", `unexpected ${method} ${path}`);
  }

  return Object.assign(state, { fetch: fakeFetch, apiKey, templateName });
}

export type FakeAgentboxV2 = ReturnType<typeof createFakeAgentboxV2>;
