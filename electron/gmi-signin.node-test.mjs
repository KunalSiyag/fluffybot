import assert from "node:assert/strict";
import test from "node:test";
import { discoverDotboxEndpoint, gmiPairingLink } from "./gmi-signin.mjs";

const KEY = "gmi_test_key_abcd1234";

const tasksBody = (items) => JSON.stringify({ items });
const runningTask = { task_status: "running", endpoint_url: "https://ct-abc123-web.caas-us1.gmicloud.ai" };

const fakeFetcher = (routes) => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url, init });
    const route = routes.find(([match]) => (typeof match === "string" ? url === match : match.test(url)));
    if (!route) return new Response("not found", { status: 404 });
    return route[1]({ url, init });
  };
  return { calls, fetcher };
};

test("discovers the running task's endpoint, sending the key as the bearer token", async () => {
  const { calls, fetcher } = fakeFetcher([
    ["https://gmi.test/v1/agents/deployments/dotbox/tasks", () => new Response(tasksBody([
      { task_status: "creating", endpoint_url: "https://ct-old-web.caas-us1.gmicloud.ai" },
      runningTask,
    ]), { status: 200 })],
  ]);
  const origin = await discoverDotboxEndpoint(KEY, { apiBase: "https://gmi.test/v1/agents", fetcher });
  assert.equal(origin, "https://ct-abc123-web.caas-us1.gmicloud.ai");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
});

test("a refused key says so; a deployment with no running task says to wait", async () => {
  const refused = fakeFetcher([[/tasks$/, () => new Response("{}", { status: 401 })]]);
  await assert.rejects(discoverDotboxEndpoint(KEY, { apiBase: "https://gmi.test", fetcher: refused.fetcher }), /refused that key/);
  const idle = fakeFetcher([[/tasks$/, () => new Response(tasksBody([{ task_status: "creating" }]), { status: 200 })]]);
  await assert.rejects(discoverDotboxEndpoint(KEY, { apiBase: "https://gmi.test", fetcher: idle.fetcher }), /not running right now/);
  const down = fakeFetcher([[/tasks$/, () => { throw new Error("reset"); }]]);
  await assert.rejects(discoverDotboxEndpoint(KEY, { apiBase: "https://gmi.test", fetcher: down.fetcher }), /could not be reached/);
});

test("trades the key for a pairing link at the discovered endpoint", async () => {
  const { calls, fetcher } = fakeFetcher([
    [/gmi\.test.*\/tasks$/, () => new Response(tasksBody([runningTask]), { status: 200 })],
    ["https://ct-abc123-web.caas-us1.gmicloud.ai/api/auth/gmi", () => new Response(JSON.stringify({ code: "ABCD-EFGH-JKLM" }), { status: 200 })],
  ]);
  const link = await gmiPairingLink(KEY, { apiBase: "https://gmi.test/v1/agents", fetcher });
  assert.equal(link, "https://ct-abc123-web.caas-us1.gmicloud.ai/pair#code=ABCD-EFGH-JKLM");
  const exchange = calls.find((call) => call.url.endsWith("/api/auth/gmi"));
  assert.equal(exchange.init.method, "POST");
  assert.deepEqual(JSON.parse(exchange.init.body), { key: KEY });
});

test("the server's refusal and an unreachable server surface their own words", async () => {
  const refused = fakeFetcher([
    [/tasks$/, () => new Response(tasksBody([runningTask]), { status: 200 })],
    [/auth\/gmi$/, () => new Response(JSON.stringify({ error: "that key cannot see this Dotbox deployment" }), { status: 401 })],
  ]);
  await assert.rejects(gmiPairingLink(KEY, { fetcher: refused.fetcher }), /cannot see this Dotbox deployment/);
  const unreachable = fakeFetcher([
    [/tasks$/, () => new Response(tasksBody([runningTask]), { status: 200 })],
    [/auth\/gmi$/, () => { throw new Error("reset"); }],
  ]);
  await assert.rejects(gmiPairingLink(KEY, { fetcher: unreachable.fetcher }), /server could not be reached/);
});
