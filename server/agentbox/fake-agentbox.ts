// In-memory Agentbox for tests, served through an injected fetch: wire shapes follow docs/fluffybot/agentbox-api.md.
export const FAKE_AGENTBOX_BASE = "http://agentbox.fake/v1/agents";

export interface FakeTask {
  id: string;
  task_status: string;
  metadata: Record<string, string>;
  endpoint_url: string | null;
  display_name?: string;
  deployment_slug: string;
  /** GETs left before a transitional status settles (pausing→paused, resuming/pending→running). */
  settleAfter: number;
}

export interface FakeCommandOutcome {
  /** Polls that still answer `running`; 0 finishes inside the synchronous wait. */
  polls?: number;
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  /** Never finishes on its own. */
  hang?: boolean;
}

interface FakeExecution {
  id: string;
  taskId: string;
  command: string;
  pollsLeft: number;
  outcome: FakeCommandOutcome;
  cancelled: boolean;
}

export interface FakeCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  authorization: string | null;
}

export function createFakeAgentbox(options: { apiKey?: string; slug?: string; idc?: string } = {}) {
  const apiKey = options.apiKey ?? "agentbox-test-key";
  const slug = options.slug ?? "fluffybot-desktop";
  const agent = { id: "dep-1", slug, idc: options.idc ?? "us-central-iowa16", runtime: "sandbox", template_build_status: "ready" };
  const tasks = new Map<string, FakeTask>();
  const executions = new Map<string, FakeExecution>();
  const files = new Map<string, Buffer>();
  const calls: FakeCall[] = [];
  /** `METHOD /path` → statuses to answer with before behaving normally. */
  const failures = new Map<string, number[]>();
  let nextTask = 1;
  let nextExecution = 1;

  const state = {
    agent,
    tasks,
    files,
    calls,
    /** GETs a new launch stays `pending`; 0 means it is `running` on the first read. */
    launchSettleAfter: 0,
    pauseSettleAfter: 0,
    resumeSettleAfter: 0,
    endpointFor: (id: string): string | null => `https://${id}.sandbox.fake`,
    exec: (_command: string): FakeCommandOutcome => ({ exit_code: 0, stdout: "", stderr: "" }),
    failNext(key: string, ...statuses: number[]) {
      failures.set(key, [...(failures.get(key) ?? []), ...statuses]);
    },
    callsTo(method: string, pattern: RegExp) {
      return calls.filter((call) => call.method === method && pattern.test(call.path));
    },
  };

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const error = (status: number, code: string, message: string) => json(status, { error: code, message });

  function settle(task: FakeTask): void {
    if (task.settleAfter > 0) {
      task.settleAfter -= 1;
      return;
    }
    if (task.task_status === "pending" || task.task_status === "resuming") task.task_status = "running";
    else if (task.task_status === "pausing") task.task_status = "paused";
    if (task.task_status === "running" && !task.endpoint_url) task.endpoint_url = state.endpointFor(task.id);
  }

  function view(task: FakeTask) {
    return {
      id: task.id,
      task_status: task.task_status,
      endpoint_url: task.task_status === "running" ? task.endpoint_url : null,
      metadata: task.metadata,
      display_name: task.display_name,
      deployment_slug: task.deployment_slug,
      deployment_id: agent.id,
      runtime: "sandbox",
    };
  }

  function finished(execution: FakeExecution) {
    if (execution.cancelled) return { execution_id: execution.id, status: "cancelled", exit_code: null, stdout: "", stderr: "" };
    const code = execution.outcome.exit_code ?? 0;
    return {
      execution_id: execution.id,
      status: code === 0 ? "succeeded" : "failed",
      exit_code: code,
      stdout: execution.outcome.stdout ?? "",
      stderr: execution.outcome.stderr ?? "",
      stdout_truncated: false,
      stderr_truncated: false,
    };
  }

  function multipartContent(body: Buffer): Buffer {
    const start = body.indexOf("\r\n\r\n") + 4;
    const end = body.lastIndexOf("\r\n--");
    return body.subarray(start, end);
  }

  async function fakeFetch(input: string, init: RequestInit = {}): Promise<Response> {
    init.signal?.throwIfAborted();
    const url = new URL(input);
    if (!url.pathname.startsWith("/v1/agents/")) return error(404, "not_found", "unknown base");
    const path = url.pathname.slice("/v1/agents".length);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const raw = init.body === undefined || init.body === null
      ? Buffer.alloc(0)
      : Buffer.from(init.body as string | Uint8Array);
    let body: unknown = null;
    if ((headers.get("content-type") ?? "").includes("application/json") && raw.length) body = JSON.parse(raw.toString("utf8"));
    calls.push({ method, path, query: Object.fromEntries(url.searchParams), body, authorization: headers.get("authorization") });

    if (headers.get("authorization") !== `Bearer ${apiKey}`) return error(401, "unauthorized", "invalid API key");
    if (!headers.get("user-agent")) return error(403, "forbidden", "user agent required");
    const failureKey = `${method} ${path.replace(/\/(task|exec)-\d+/g, "/:id")}`;
    const queued = failures.get(failureKey);
    if (queued?.length) {
      const status = queued.shift() as number;
      return error(status, status === 429 ? "rate_limited" : "upstream_error", `injected ${status}`);
    }

    let match: RegExpExecArray | null;
    if (method === "GET" && path === `/deployments/${slug}`) return json(200, agent);
    if (method === "POST" && path === `/deployments/${slug}/tasks`) {
      const request = body as Record<string, unknown>;
      if (!request.snapshot_id && (!request.idc_name || !request.instance_type)) return error(422, "invalid_request", "idc_name and instance_type are required");
      const id = `task-${nextTask++}`;
      tasks.set(id, {
        id,
        task_status: "pending",
        metadata: (request.metadata ?? {}) as Record<string, string>,
        endpoint_url: null,
        display_name: request.display_name as string | undefined,
        deployment_slug: slug,
        settleAfter: state.launchSettleAfter,
      });
      return json(202, { task_id: id, container_id: `ctr-${id}`, status: "pending" });
    }
    if (method === "GET" && path === "/tasks") {
      const statuses = url.searchParams.get("status")?.split(",") ?? null;
      const filters = [...url.searchParams].flatMap(([key, value]) => {
        const name = /^metadata\[(.+)\]$/.exec(key)?.[1];
        return name ? [[name, value] as const] : [];
      });
      const page = Number(url.searchParams.get("page") ?? 1);
      const pageSize = Number(url.searchParams.get("page_size") ?? 20);
      for (const task of tasks.values()) settle(task);
      const all = [...tasks.values()].filter((task) =>
        (statuses ? statuses.includes(task.task_status) : !["stopped", "deleted"].includes(task.task_status))
        && filters.every(([key, value]) => task.metadata[key] === value));
      return json(200, { items: all.slice((page - 1) * pageSize, page * pageSize).map(view), total: all.length, page, page_size: pageSize });
    }
    if ((match = /^\/tasks\/([^/]+)(?:\/(.+))?$/.exec(path))) {
      const task = tasks.get(match[1]);
      if (!task || task.task_status === "deleted") return error(404, "not_found", "task not found");
      const rest = match[2] ?? "";
      if (method === "GET" && rest === "") {
        settle(task);
        return json(200, view(task));
      }
      if (method === "DELETE" && rest === "") {
        task.task_status = "deleted";
        return json(200, { task_id: task.id, status: "deleted" });
      }
      if (method === "POST" && rest === "pause") {
        if (task.task_status !== "running") return error(409, "task_not_running", "task is not running");
        task.task_status = "pausing";
        task.settleAfter = state.pauseSettleAfter;
        return json(202, { task_id: task.id, state: "pausing" });
      }
      if (method === "POST" && rest === "resume") {
        if (task.task_status !== "paused") return error(409, "task_not_paused", "task is not paused");
        task.task_status = "resuming";
        task.settleAfter = state.resumeSettleAfter;
        return json(202, { task_id: task.id, state: "resuming", expiry_pinned: false });
      }
      if (task.task_status !== "running" && rest !== "") return error(409, "task_not_running", "task is not running");
      if (method === "POST" && rest === "executions") {
        const request = body as { command: string; wait?: boolean };
        const outcome = state.exec(request.command);
        const execution: FakeExecution = {
          id: `exec-${nextExecution++}`,
          taskId: task.id,
          command: request.command,
          pollsLeft: outcome.polls ?? 0,
          outcome,
          cancelled: false,
        };
        executions.set(execution.id, execution);
        if (request.wait !== false && !outcome.hang && execution.pollsLeft === 0) return json(200, finished(execution));
        return json(202, { execution_id: execution.id, status: "running", exit_code: null });
      }
      if ((match = /^executions\/([^/]+)(\/cancel)?$/.exec(rest))) {
        const execution = executions.get(match[1]);
        if (!execution || execution.taskId !== task.id) return error(404, "not_found", "execution not found");
        if (method === "POST" && match[2]) {
          execution.cancelled = true;
          return json(202, { execution_id: execution.id, status: "cancelling" });
        }
        if (method === "GET" && !match[2]) {
          if (execution.cancelled) return json(200, finished(execution));
          if (execution.outcome.hang) return json(200, { execution_id: execution.id, status: "running", exit_code: null });
          if (execution.pollsLeft > 0) {
            execution.pollsLeft -= 1;
            return json(200, { execution_id: execution.id, status: "running", exit_code: null });
          }
          return json(200, finished(execution));
        }
      }
      if (rest === "files") {
        const filePath = url.searchParams.get("path") ?? "";
        if (method === "GET") {
          const content = files.get(`${task.id}:${filePath}`);
          if (!content) return error(404, "not_found", "file not found");
          return new Response(new Uint8Array(content), {
            status: 200,
            headers: { "content-type": "application/octet-stream", "content-length": String(content.length) },
          });
        }
        if (method === "POST") {
          files.set(`${task.id}:${filePath}`, multipartContent(raw));
          return json(200, [{ path: filePath }]);
        }
      }
    }
    return error(404, "not_found", `unexpected ${method} ${path}`);
  }

  return Object.assign(state, { fetch: fakeFetch, apiKey, slug });
}

export type FakeAgentbox = ReturnType<typeof createFakeAgentbox>;
