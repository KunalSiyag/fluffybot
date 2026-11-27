import assert from "node:assert/strict";
import { test } from "node:test";
import { appModule } from "./app-modules.mts";

const { ensureFluffyBot } = await appModule("gmi-fluffybot.generated.ts");

const API = "https://gmi.test/v1/agents";
const KEY = "gmi-test-key-0123456789";
const OLD = "https://ct-old-web.caas.test";
const NEW = "https://ct-new-web.caas.test";

/** A GMI account and the servers its tasks expose: `old` ones answer as the Dotbox release 10 image does. */
function account(tasks: Array<Record<string, unknown>>, servers: Record<string, "old" | "new">, onSleep: () => void = () => {}) {
  const requests: string[] = [];
  let clock = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    if (url.startsWith(API)) return url.slice(API.length).startsWith("/tasks") ? json(200, { items: tasks }) : json(404, {});
    const { origin, pathname } = new URL(url);
    const kind = servers[origin];
    if (!kind) throw new TypeError("fetch failed");
    const name = kind === "old" ? "openmausbot" : "fluffybot";
    if (pathname === `/.well-known/${name}/environment`) return json(200, { environmentId: `env-${kind}` });
    if (pathname === "/api/health") return json(200, { app: name });
    return json(404, {});
  }) as typeof fetch;
  const run = () => ensureFluffyBot(KEY, {
    fetcher, apiBase: API, now: () => clock, sleep: async (ms: number) => { clock += ms; onSleep(); }, startTimeoutMs: 60_000,
  });
  return { run, requests };
}

test("finds the box an older release runs, which answers its environment only at the old well-known path", async () => {
  const gmi = account(
    [{ id: "t-10", task_status: "running", endpoint_url: `${OLD}/`, deployment_slug: "dotbox-app-10-kunalsiyag", display_name: "dotbox" }],
    { [OLD]: "old" },
  );
  assert.deepEqual(await gmi.run(), { origin: OLD, created: false, taskId: "t-10", deployment: "dotbox-app-10-kunalsiyag" });
  assert.deepEqual(gmi.requests.filter((url) => url.startsWith(OLD)), [
    `${OLD}/.well-known/fluffybot/environment`,
    `${OLD}/.well-known/openmausbot/environment`,
  ]);
});

test("asks a current box at the current path only", async () => {
  const gmi = account(
    [{ id: "t-11", task_status: "running", endpoint_url: `${NEW}/`, deployment_slug: "fluffybot-app-11", display_name: "fluffybot" }],
    { [NEW]: "new" },
  );
  assert.equal((await gmi.run()).origin, NEW);
  assert.deepEqual(gmi.requests.filter((url) => url.startsWith(NEW)), [`${NEW}/.well-known/fluffybot/environment`]);
});

test("waits for an older release's box that is still starting, and takes its health answer", async () => {
  const task: Record<string, unknown> = { id: "t-10", task_status: "pending", endpoint_url: `${OLD}/`, deployment_slug: "dotbox-app-10", display_name: "dotbox" };
  const gmi = account([task], { [OLD]: "old" }, () => { task.task_status = "running"; });
  assert.equal((await gmi.run()).origin, OLD);
  assert.ok(gmi.requests.includes(`${OLD}/api/health`));
});
