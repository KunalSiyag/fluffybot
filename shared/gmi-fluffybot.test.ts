import { describe, expect, it } from "vitest";

import {
  adoptedFrom, canHandOver, deleteFluffyBotTask, FLUFFYBOT_RELEASE, FluffyBotSetupError, ensureFluffyBot, handoverCandidates, handoverSources, isOwnTask,
  isReleaseDeployment, relayHome, releaseNumber, servedExpoUsername, type FluffyBotStep,
} from "./gmi-fluffybot.ts";

const API = "https://gmi.test/v1/agents";
const KEY = "gmi-test-key-0123456789";
const HOME = "https://ct-home-web.caas.test";

interface Call { method: string; url: string; body?: Record<string, unknown>; auth?: string }

/** A GMI account as the agents gateway presents it, plus the FluffyBot servers its tasks expose. */
function account(setup: {
  tasks?: Array<Record<string, unknown>>;
  deployments?: Record<string, Record<string, unknown>>;
  /** `dotbox`: a box released as Dotbox, which answers its descriptor only at the earlier address. */
  servers?: Record<string, { fluffybot?: boolean; dotbox?: boolean; healthyAfter?: number; stopped?: boolean; handover?: string }>;
  launch?: (state: ReturnType<typeof account>) => { status: number; body?: unknown };
  key?: string;
}) {
  const state = {
    calls: [] as Call[],
    tasks: [...(setup.tasks ?? [])],
    deployments: { ...setup.deployments },
    servers: { ...setup.servers },
    clock: 0,
    steps: [] as FluffyBotStep[],
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    state.calls.push({ method, url, ...(body ? { body } : {}), ...(headers.authorization ? { auth: headers.authorization } : {}) });
    if (url.startsWith(API)) {
      if (headers.authorization !== `Bearer ${setup.key ?? KEY}`) return json(401, { error: "unauthorized" });
      const path = url.slice(API.length);
      if (method === "GET" && path.startsWith("/tasks")) return json(200, { items: state.tasks });
      const deployment = /^\/deployments\/([^/]+)$/.exec(path);
      if (method === "GET" && deployment) {
        const found = state.deployments[deployment[1]!];
        return found ? json(200, found) : json(404, { error: "not_found" });
      }
      if (method === "POST" && path === "/deployments") {
        const slug = String(body!.title);
        state.deployments[slug] = { slug, template_build_status: "building" };
        return json(201, state.deployments[slug]);
      }
      if (method === "POST" && /^\/deployments\/[^/]+\/tasks$/.test(path)) {
        const answer = setup.launch ? setup.launch(state) : (() => {
          state.tasks.push({ id: "task-new", task_status: "pending", deployment_slug: path.split("/")[2], display_name: "fluffybot" });
          return { status: 202, body: { task_id: "task-new", status: "pending" } };
        })();
        return answer.body === undefined ? new Response("<html>bad gateway</html>", { status: answer.status }) : json(answer.status, answer.body);
      }
      return json(404, { error: "not_found" });
    }
    const origin = new URL(url).origin;
    const server = state.servers[origin];
    if (!server) throw new TypeError("fetch failed");
    if (server.handover && url.endsWith(server.dotbox ? "/dotbox/handover" : "/fluffybot/handover")) return json(200, { version: 1, instance: "old", state: server.handover });
    if (server.stopped) return new Response("", { status: 502 });
    if (url.endsWith(server.dotbox ? "/.well-known/openmausbot/environment" : "/.well-known/fluffybot/environment")) {
      return server.fluffybot === false ? json(404, {}) : json(200, { environmentId: "env-1", label: "FluffyBot", capabilities: { gmiSignIn: true } });
    }
    if (url.endsWith("/api/health")) return state.clock >= (server.healthyAfter ?? 0) ? json(200, { app: "fluffybot" }) : json(503, {});
    return json(404, {});
  }) as typeof fetch;
  const run = (options: { create?: boolean; key?: string; expoUsername?: string; replace?: boolean; ignoreTask?: string; onStarted?: (origin: string) => void } = {}) => ensureFluffyBot(options.key ?? KEY, {
    fetcher,
    apiBase: API,
    create: options.create,
    replace: options.replace,
    ignoreTask: options.ignoreTask,
    onStarted: options.onStarted,
    expoUsername: options.expoUsername,
    now: () => state.clock,
    sleep: async (ms) => { state.clock += ms; state.tick?.(); },
    onStep: (step) => state.steps.push(step),
    startTimeoutMs: 60_000,
  });
  return Object.assign(state, { run, tick: undefined as (() => void) | undefined });
}

const posts = (gmi: { calls: Call[] }) => gmi.calls.filter((call) => call.method === "POST").map((call) => call.url.slice(API.length));

describe("ensureFluffyBot", () => {
  it("signs in to the FluffyBot already running in the account, whatever it is called, and creates nothing", async () => {
    const gmi = account({
      tasks: [
        { id: "t1", task_status: "running", endpoint_url: "https://6080-box.sandbox.test/", deployment_slug: "fluffybot-desktop", display_name: "bot-1" },
        { id: "t2", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: "fluffybot-rev14", display_name: "fluffybot-11" },
      ],
      servers: { "https://6080-box.sandbox.test": { fluffybot: false }, [HOME]: {} },
    });
    expect(await gmi.run({ create: true })).toMatchObject({ origin: HOME, created: false });
    expect(posts(gmi)).toEqual([]);
  });

  it("picks the newest release when an update left the older FluffyBot running, whatever order GMI lists them in", async () => {
    const OLD = "https://ct-old-web.caas.test";
    const tasks = [
      { id: "t-old", task_status: "running", endpoint_url: `${OLD}/`, deployment_slug: "fluffybot-app-4", display_name: "fluffybot" },
      { id: "t-new", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: "fluffybot-app-6-kunal", display_name: "fluffybot" },
    ];
    expect(await account({ tasks, servers: { [OLD]: {}, [HOME]: {} } }).run()).toMatchObject({ origin: HOME, taskId: "t-new" });
    expect(await account({ tasks: [...tasks].reverse(), servers: { [OLD]: {}, [HOME]: {} } }).run()).toMatchObject({ origin: HOME, taskId: "t-new" });
  });

  it("finds the box released as Dotbox (dotbox-app-10, task dotbox), and counts this release as newer", async () => {
    const OLD = "https://ct-old-web.caas.test";
    const PC = "https://6080-box.sandbox.test";
    const old = { id: "t-old", task_status: "running", endpoint_url: `${OLD}/`, deployment_slug: "dotbox-app-10", display_name: "dotbox" };
    const computer = { id: "t-pc", task_status: "running", endpoint_url: `${PC}/`, deployment_slug: "dotbox-desktop", display_name: "bot-1" };
    const gmi = account({ tasks: [computer, old], servers: { [OLD]: { dotbox: true }, [PC]: { fluffybot: false } } });
    expect(await gmi.run({ create: true })).toMatchObject({ origin: OLD, created: false, taskId: "t-old", deployment: "dotbox-app-10" });
    expect(posts(gmi)).toEqual([]);
    const both = [old, { id: "t-new", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: "fluffybot-app-11", display_name: "fluffybot" }];
    expect(await account({ tasks: both, servers: { [OLD]: { dotbox: true }, [HOME]: {} } }).run()).toMatchObject({ origin: HOME, taskId: "t-new" });
    expect(await account({ tasks: [...both].reverse(), servers: { [OLD]: { dotbox: true }, [HOME]: {} } }).run()).toMatchObject({ origin: HOME, taskId: "t-new" });
  });

  it("numbers releases on across the rename, and knows the box's own tasks under both names", () => {
    expect(releaseNumber("dotbox-app-10")).toBe(10);
    expect(releaseNumber("dotbox-app-10-kunal")).toBe(10);
    expect(releaseNumber("fluffybot-app-11")).toBe(11);
    expect(releaseNumber("fluffybot-desktop")).toBe(0);
    expect(releaseNumber("dotbox-desktop")).toBe(0);
    expect(isReleaseDeployment("dotbox-app-10")).toBe(true);
    expect(isReleaseDeployment("dotbox-desktop")).toBe(false);
    expect(isOwnTask({ deployment: "", name: "dotbox" })).toBe(true);
    expect(isOwnTask({ deployment: "", name: "fluffybot" })).toBe(true);
    expect(isOwnTask({ deployment: "dotbox-desktop", name: "bot-1" })).toBe(false);
    expect(FLUFFYBOT_RELEASE).toMatchObject({ title: "fluffybot-app-12", image: "docker.io/kunalsiyag1/fluffybot:app-12" });
    expect(releaseNumber(FLUFFYBOT_RELEASE.title)).toBeGreaterThan(releaseNumber("dotbox-app-10"));
  });

  it("never sends the key anywhere but GMI", async () => {
    const gmi = account({ tasks: [{ id: "t2", task_status: "running", endpoint_url: `${HOME}/` }], servers: { [HOME]: {} } });
    await gmi.run();
    expect(gmi.calls.filter((call) => !call.url.startsWith(API)).every((call) => call.auth === undefined)).toBe(true);
  });

  it("says the key is wrong when GMI refuses it, and when it is not a key at all", async () => {
    await expect(account({ key: "another-key-entirely" }).run()).rejects.toMatchObject({ code: "bad-key" });
    const gmi = account({});
    await expect(gmi.run({ key: "short" })).rejects.toBeInstanceOf(FluffyBotSetupError);
    expect(gmi.calls).toEqual([]);
  });

  it("does not create a FluffyBot unless the caller allows it", async () => {
    const gmi = account({});
    await expect(gmi.run()).rejects.toMatchObject({ code: "no-fluffybot" });
    expect(posts(gmi)).toEqual([]);
  });

  it("creates the deployment with the key as a secret, waits for the image, starts a container and waits for the server", async () => {
    const gmi = account({ servers: { [HOME]: { healthyAfter: 30_000 } } });
    gmi.tick = () => {
      const deployment = gmi.deployments[FLUFFYBOT_RELEASE.title];
      if (deployment && gmi.clock >= 10_000) deployment.template_build_status = "ready";
      const task = gmi.tasks.find((item) => item.id === "task-new");
      if (task && gmi.clock >= 20_000) Object.assign(task, { task_status: "running", endpoint_url: `${HOME}/` });
    };
    expect(await gmi.run({ create: true })).toMatchObject({ origin: HOME, created: true });
    expect(posts(gmi)).toEqual(["/deployments", `/deployments/${FLUFFYBOT_RELEASE.title}/tasks`]);
    const created = gmi.calls.find((call) => call.method === "POST" && call.url === `${API}/deployments`)!.body!;
    expect(created).toMatchObject({
      title: FLUFFYBOT_RELEASE.title,
      image_url: FLUFFYBOT_RELEASE.image,
      runtime: "container",
      assign_public_ip: false,
      ports: [{ container_port: 8080, application_name: "web", protocol: "HTTPS/1.1" }],
    });
    const env = created.env as Array<{ name: string; value: string; secret: boolean }>;
    expect(env.find((entry) => entry.name === "GMI_AGENTBOX_API_KEY")).toEqual({ name: "GMI_AGENTBOX_API_KEY", value: KEY, secret: true });
    expect(env.filter((entry) => entry.secret).map((entry) => entry.name)).toEqual(["GMI_AGENTBOX_API_KEY"]);
    expect(gmi.steps).toEqual(["key", "find", "create", "build", "start", "boot"]);
  });

  it("gives a FluffyBot made for an Expo account its own deployment, with the account as a plain setting", async () => {
    const gmi = account({
      deployments: { [FLUFFYBOT_RELEASE.title]: { slug: FLUFFYBOT_RELEASE.title, template_build_status: "ready" } },
      servers: { [HOME]: {} },
    });
    const title = `${FLUFFYBOT_RELEASE.title}-kunal-s`;
    gmi.tick = () => {
      const deployment = gmi.deployments[title];
      if (deployment) deployment.template_build_status = "ready";
      const task = gmi.tasks.find((item) => item.id === "task-new");
      if (task) Object.assign(task, { task_status: "running", endpoint_url: HOME });
    };
    expect(await gmi.run({ create: true, expoUsername: " Kunal_S " })).toMatchObject({ origin: HOME, created: true });
    expect(posts(gmi)).toEqual(["/deployments", `/deployments/${title}/tasks`]);
    const created = gmi.calls.find((call) => call.method === "POST" && call.url === `${API}/deployments`)!.body!;
    expect(created.title).toBe(title);
    const env = created.env as Array<{ name: string; value: string; secret: boolean }>;
    expect(env.find((entry) => entry.name === "FLUFFYBOT_EXPO_USERNAME")).toEqual({ name: "FLUFFYBOT_EXPO_USERNAME", value: "Kunal_S", secret: false });
  });

  it("refuses an Expo account name that is not one before calling GMI", async () => {
    const gmi = account({});
    await expect(gmi.run({ create: true, expoUsername: 'a","x":"' })).rejects.toMatchObject({ code: "bad-expo-username" });
    expect(gmi.calls).toEqual([]);
  });

  it("reuses a deployment that exists and only starts a container from it", async () => {
    const gmi = account({ deployments: { [FLUFFYBOT_RELEASE.title]: { slug: FLUFFYBOT_RELEASE.title, template_build_status: "ready" } }, servers: { [HOME]: {} } });
    gmi.tick = () => {
      const task = gmi.tasks.find((item) => item.id === "task-new");
      if (task) Object.assign(task, { task_status: "running", endpoint_url: `${HOME}/` });
    };
    expect(await gmi.run({ create: true })).toMatchObject({ origin: HOME, created: true });
    expect(posts(gmi)).toEqual([`/deployments/${FLUFFYBOT_RELEASE.title}/tasks`]);
  });

  it("waits for a FluffyBot that is still starting instead of creating a second one", async () => {
    const gmi = account({ tasks: [{ id: "t9", task_status: "creating", deployment_slug: FLUFFYBOT_RELEASE.title, display_name: "fluffybot" }], servers: { [HOME]: {} } });
    gmi.tick = () => Object.assign(gmi.tasks[0]!, { task_status: "running", endpoint_url: `${HOME}/` });
    expect(await gmi.run({ create: true })).toMatchObject({ origin: HOME, created: false });
    expect(posts(gmi)).toEqual([]);
  });

  it("finds the container GMI created behind a 502 answer", async () => {
    const gmi = account({
      deployments: { [FLUFFYBOT_RELEASE.title]: { slug: FLUFFYBOT_RELEASE.title } },
      servers: { [HOME]: {} },
      launch: (state) => {
        state.tasks.push({ id: "task-ghost", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: FLUFFYBOT_RELEASE.title, display_name: "fluffybot" });
        return { status: 502 };
      },
    });
    expect(await gmi.run({ create: true })).toMatchObject({ origin: HOME, created: true });
  });

  it("reports GMI's own reason when the container fails to start, and when GMI refuses the launch", async () => {
    const failed = account({
      deployments: { [FLUFFYBOT_RELEASE.title]: { slug: FLUFFYBOT_RELEASE.title } },
      launch: (state) => {
        state.tasks.push({ id: "task-bad", task_status: "error", last_error: "Resource.QuotaExceeded", deployment_slug: FLUFFYBOT_RELEASE.title, display_name: "fluffybot" });
        return { status: 202, body: { task_id: "task-bad" } };
      },
    });
    await expect(failed.run({ create: true })).rejects.toThrow("Resource.QuotaExceeded");
    const refused = account({
      deployments: { [FLUFFYBOT_RELEASE.title]: { slug: FLUFFYBOT_RELEASE.title } },
      launch: () => ({ status: 422, body: { error: "upstream_auth_failed", message: "the account is not enabled for containers" } }),
    });
    await expect(refused.run({ create: true })).rejects.toThrow("the account is not enabled for containers");
  });

  it("finds a box whose server stopped long after it started, by its handover, so it can still be updated", async () => {
    const started = Date.parse("2026-11-20T07:46:22.665602Z");
    const gmi = account({
      tasks: [{ id: "t10", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: "dotbox-app-10-kunal", display_name: "dotbox", created_at: "2026-11-20T07:46:22.665602Z" }],
      servers: { [HOME]: { dotbox: true, stopped: true, handover: "serving" } },
    });
    gmi.clock = started + 8 * 24 * 3_600_000;
    expect(await gmi.run({ create: true })).toEqual({ origin: HOME, created: false, taskId: "t10", deployment: "dotbox-app-10-kunal", serverDown: true });
    expect(posts(gmi)).toEqual([]);
    expect(gmi.steps).not.toContain("boot");
  });

  it("waits for a box that only just started, whose handover answers before its server does", async () => {
    const gmi = account({
      tasks: [{ id: "t11", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: FLUFFYBOT_RELEASE.title, display_name: "fluffybot", created_at: "2026-11-28T10:00:00Z" }],
      servers: { [HOME]: { stopped: true, handover: "adopting" } },
    });
    gmi.clock = Date.parse("2026-11-28T10:02:00Z");
    await expect(gmi.run({ create: true })).rejects.toMatchObject({ code: "timeout" });
    expect(gmi.steps).toContain("boot");
    expect(posts(gmi)).toEqual([]);
  });

  it("does not count a box whose home moved to a newer one", async () => {
    const gmi = account({
      tasks: [{ id: "t10", task_status: "running", endpoint_url: `${HOME}/`, deployment_slug: "dotbox-app-10", display_name: "dotbox", created_at: "2026-11-20T07:46:22Z" }],
      servers: { [HOME]: { dotbox: true, stopped: true, handover: "moved" } },
    });
    gmi.clock = Date.parse("2026-11-28T10:00:00Z");
    await expect(gmi.run()).rejects.toMatchObject({ code: "timeout" });
  });

  it("gives up with a clear message when the container never answers", async () => {
    const gmi = account({ tasks: [{ id: "t9", task_status: "pending", deployment_slug: FLUFFYBOT_RELEASE.title, display_name: "fluffybot" }] });
    await expect(gmi.run({ create: true })).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("servedExpoUsername", () => {
  const manifest = (expoGo: Record<string, unknown>) =>
    `--fluffybot-expo-go\r\ncontent-disposition: form-data; name="manifest"\r\ncontent-type: application/json\r\n\r\n${JSON.stringify({ id: "m", extra: { expoGo } })}\r\n--fluffybot-expo-go--\r\n`;
  const serving = (body: string, status = 200) => {
    const asked: Array<{ url: string; platform?: string }> = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      asked.push({ url: String(input), platform: headers["expo-platform"] });
      return new Response(body, { status });
    }) as typeof fetch;
    return { asked, fetcher };
  };

  it("reads the account from the manifest an iPhone is given", async () => {
    const edge = serving(manifest({ debuggerHost: "ct-home-web.caas.test", username: "kunal" }));
    expect(await servedExpoUsername(HOME, edge.fetcher)).toBe("kunal");
    expect(edge.asked).toEqual([{ url: `${HOME}/`, platform: "ios" }]);
  });

  it("answers null when the manifest names no account, is not a manifest, or cannot be fetched", async () => {
    expect(await servedExpoUsername(HOME, serving(manifest({ debuggerHost: "h" })).fetcher)).toBeNull();
    expect(await servedExpoUsername(HOME, serving("<html>FluffyBot</html>").fetcher)).toBeNull();
    expect(await servedExpoUsername(HOME, serving("", 502).fetcher)).toBeNull();
    expect(await servedExpoUsername(HOME, (async () => { throw new TypeError("fetch failed"); }) as typeof fetch)).toBeNull();
  });
});

describe("updating a FluffyBot", () => {
  const OLD = "https://ct-old-web.caas.test";

  it("starts this release's FluffyBot beside an older one that runs, and reports which one it found", async () => {
    const gmi = account({
      tasks: [{ id: "task-old", task_status: "running", endpoint_url: `${OLD}/`, deployment_slug: "fluffybot-app-1", display_name: "fluffybot" }],
      servers: { [OLD]: {}, [HOME]: {} },
    });
    expect(await gmi.run()).toMatchObject({ origin: OLD, created: false, taskId: "task-old", deployment: "fluffybot-app-1" });
    gmi.tick = () => {
      const created = gmi.tasks.find((task) => task.id === "task-new");
      if (created) Object.assign(created, { task_status: "running", endpoint_url: `${HOME}/` });
      const deployment = gmi.deployments[FLUFFYBOT_RELEASE.title];
      if (deployment) deployment.template_build_status = "ready";
    };
    expect(await gmi.run({ create: true, replace: true })).toMatchObject({ origin: HOME, created: true, taskId: "task-new", deployment: FLUFFYBOT_RELEASE.title });
    const created = gmi.calls.find((call) => call.method === "POST" && call.url === `${API}/deployments`);
    expect(created?.body?.env).toContainEqual({ name: "FLUFFYBOT_HANDOVER", value: "previous", secret: false });
  });

  it("deletes the old container with the person's key", async () => {
    const calls: Array<{ url: string; method?: string; auth?: string }> = [];
    const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(url), method: init?.method, auth: headers.authorization });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    await deleteFluffyBotTask(KEY, "task/old", { fetcher, apiBase: API });
    expect(calls).toEqual([{ url: `${API}/tasks/task%2Fold`, method: "DELETE", auth: `Bearer ${KEY}` }]);
  });

  it("tells a FluffyBot that can send its home from one that predates it", async () => {
    const answers = (status: unknown, check = 200) => (async (url: RequestInfo | URL) =>
      String(url).endsWith("/check") ? new Response("{}", { status: check }) : new Response(JSON.stringify(status), { status: 200 })) as typeof fetch;
    expect(await canHandOver(OLD, KEY, { fetcher: answers({ version: 1, state: "serving", instance: "a" }) })).toBe("yes");
    expect(await canHandOver(OLD, KEY, { fetcher: answers({ version: 1, state: "serving", instance: "a" }), self: "a" })).toBe("self");
    expect(await canHandOver(OLD, KEY, { fetcher: answers({ version: 1, state: "serving", instance: "a" }, 401) })).toBe("other-key");
    expect(await canHandOver(OLD, KEY, { fetcher: answers({ version: 1, state: "moved", instance: "a" }) })).toBe("busy");
    expect(await canHandOver(OLD, KEY, { fetcher: answers({ ok: true }) })).toBe("too-old");
    expect(await canHandOver(OLD, KEY, { fetcher: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch })).toBe("unreachable");
  });

  it("says when GMI gave no list, apart from a list with nothing to take a home from", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    expect(await handoverCandidates(KEY, { fetcher: down, apiBase: API })).toEqual({ listed: false, boxes: [] });
    const empty = (async () => new Response(JSON.stringify({ items: [] }), { status: 200 })) as typeof fetch;
    expect(await handoverCandidates(KEY, { fetcher: empty, apiBase: API })).toEqual({ listed: true, boxes: [] });
  });

  describe("carrying a home across for a new FluffyBot that cannot reach the old one", () => {
    const NEW = "https://ct-new-web.caas.test";
    const ARCHIVE = "a home, gzipped";
    const boxes = (importStatus = 200) => {
      const calls: string[] = [];
      let received = "";
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url}`);
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
        if (new Headers(init?.headers).get("authorization") !== `Bearer ${KEY}` && method !== "GET") return json({}, 401);
        if (url === `${OLD}/fluffybot/handover`) return new Response("", { status: 502 });
        if (url === `${OLD}/dotbox/handover`) return json({ version: 1, instance: "old", state: "serving" });
        if (url === `${OLD}/dotbox/handover/export`) return new Response(ARCHIVE, { status: 200, headers: { "x-dotbox-handover": "1" } });
        if (url === `${NEW}/fluffybot/handover`) return json({ version: 1, instance: "new", state: "adopting", error: "the old FluffyBot could not be reached" });
        if (url === `${NEW}/fluffybot/handover/import`) {
          received = await new Response(init?.body).text();
          return importStatus === 200 ? json({ version: 1, state: "adopting" }) : json({ error: "too large" }, importStatus);
        }
        return json({});
      }) as typeof fetch;
      return { fetcher, calls, received: () => received };
    };

    it("takes the archive from the old one, gives it to the new one, and tells the old one where it went", async () => {
      const net = boxes();
      expect(await relayHome(OLD, NEW, KEY, net.fetcher)).toEqual({ ok: true });
      expect(net.received()).toBe(ARCHIVE);
      expect(net.calls.filter((call) => call.startsWith("POST") || call.startsWith("PUT"))).toEqual([
        `POST ${OLD}/dotbox/handover/export`,
        `PUT ${NEW}/fluffybot/handover/import`,
        `POST ${OLD}/dotbox/handover/done`,
      ]);
    });

    it("lets the old one run again when the new one does not take the home", async () => {
      const net = boxes(413);
      expect(await relayHome(OLD, NEW, KEY, net.fetcher)).toEqual({ ok: false, error: "the new FluffyBot did not take the home (413: too large)" });
      expect(net.calls.at(-1)).toBe(`POST ${OLD}/dotbox/handover/cancel`);
    });
  });

  it("starts a new container instead of waiting for one it was told was just deleted, and says where it runs before it answers", async () => {
    const gmi = account({
      tasks: [{ id: "task-gone", task_status: "running", endpoint_url: "https://ct-gone-web.caas.test/", deployment_slug: FLUFFYBOT_RELEASE.title, display_name: "fluffybot" }],
      deployments: { [FLUFFYBOT_RELEASE.title]: { slug: FLUFFYBOT_RELEASE.title, template_build_status: "ready" } },
      servers: { [HOME]: {} },
    });
    gmi.tick = () => {
      const created = gmi.tasks.find((task) => task.id === "task-new");
      if (created) Object.assign(created, { task_status: "running", endpoint_url: `${HOME}/` });
    };
    const started: string[] = [];
    const found = await gmi.run({ create: true, replace: true, ignoreTask: "task-gone", onStarted: (origin) => started.push(origin) });
    expect(found).toMatchObject({ origin: HOME, created: true, taskId: "task-new" });
    expect(started).toEqual([HOME]);
  });

  it("asks a box released as Dotbox at the handover address it answers on", async () => {
    const asked: string[] = [];
    const reached = new Set<string>();
    const dotbox = (async (url: RequestInfo | URL, init?: RequestInit) => {
      reached.add(new URL(String(url)).origin);
      const path = String(url).replace(/^https:\/\/[^/]+/, "");
      asked.push(`${init?.method ?? "GET"} ${path}`);
      if (String(url).startsWith(API)) {
        return Response.json({ items: [
          { id: "t-old", task_status: "running", endpoint_url: `${OLD}/`, deployment_slug: "dotbox-app-10", display_name: "dotbox" },
          { id: "t-hand", task_status: "running", endpoint_url: "https://ct-hand-web.caas.test/", deployment_slug: "", display_name: "dotbox" },
          { id: "t-pc", task_status: "running", endpoint_url: "https://6080-box.sandbox.test/", deployment_slug: "dotbox-desktop", display_name: "bot-1" },
        ] });
      }
      if (path === "/dotbox/handover") return Response.json({ version: 1, state: "serving", instance: "a", adopted: { from: "https://older.example" } });
      if (path === "/dotbox/handover/check") return new Response("{}", { status: 200 });
      return new Response("<!doctype html><title>Dotbox</title>", { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    expect(await canHandOver(OLD, KEY, { fetcher: dotbox })).toBe("yes");
    expect(asked).toEqual(["GET /fluffybot/handover", "GET /dotbox/handover", "POST /dotbox/handover/check"]);
    expect(await adoptedFrom(OLD, dotbox)).toBe("https://older.example");
    expect(await handoverSources(KEY, { fetcher: dotbox, apiBase: API })).toEqual([OLD, "https://ct-hand-web.caas.test"]);
    expect(reached.has("https://6080-box.sandbox.test")).toBe(false);
  });
});
