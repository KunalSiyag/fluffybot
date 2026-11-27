import assert from "node:assert/strict";
import test from "node:test";
import { gmiPairingLink } from "./gmi-signin.mjs";

const KEY = "gmi_test_key_abcd1234";
const API = "https://gmi.test/v1/agents";
const HOME = "https://ct-abc123-web.caas-us1.gmicloud.ai";

const json = (status, body) => new Response(JSON.stringify(body), { status });

/** A GMI account running one FluffyBot, and that FluffyBot's own answers. */
const fakeFetcher = (routes = []) => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url, init });
    const route = routes.find(([match]) => match.test(url));
    if (route) return route[1]({ url, init });
    if (url === `${API}/tasks?page_size=100`) return json(200, { items: [{ id: "t1", task_status: "running", endpoint_url: HOME }] });
    if (url === `${HOME}/.well-known/fluffybot/environment`) return json(200, { environmentId: "env-1" });
    if (url === `${HOME}/api/auth/gmi`) return json(200, { code: "ABCD-EFGH-JKLM" });
    return new Response("not found", { status: 404 });
  };
  return { calls, fetcher };
};

test("finds the account's FluffyBot and trades the key for a pairing link there", async () => {
  const { calls, fetcher } = fakeFetcher();
  const link = await gmiPairingLink(` ${KEY} `, { apiBase: API, fetcher });
  assert.equal(link, `${HOME}/pair#code=ABCD-EFGH-JKLM`);
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
  const exchange = calls.find((call) => call.url.endsWith("/api/auth/gmi"));
  assert.equal(exchange.init.method, "POST");
  assert.deepEqual(JSON.parse(exchange.init.body), { key: KEY });
});

test("a silent reconnect never starts a FluffyBot; a sign-in the person started may", async () => {
  const empty = () => fakeFetcher([[/\/tasks\?/, () => json(200, { items: [] })]]);
  const silent = empty();
  await assert.rejects(gmiPairingLink(KEY, { apiBase: API, fetcher: silent.fetcher }), /no FluffyBot running/);
  assert.equal(silent.calls.some((call) => call.init.method === "POST"), false);

  let launched = false;
  const asked = fakeFetcher([
    [/\/tasks\?/, () => json(200, { items: launched ? [{ id: "t2", task_status: "running", endpoint_url: HOME, display_name: "fluffybot" }] : [] })],
    [/\/deployments\/[^/]+$/, () => json(200, { slug: "fluffybot-app-1", template_build_status: "ready" })],
    [/\/deployments\/[^/]+\/tasks$/, () => { launched = true; return json(202, { task_id: "t2" }); }],
    [/\/api\/health$/, () => json(200, {})],
  ]);
  const link = await gmiPairingLink(KEY, { apiBase: API, fetcher: asked.fetcher, create: true, sleep: async () => {} });
  assert.equal(link, `${HOME}/pair#code=ABCD-EFGH-JKLM`);
});

test("a refused key, the server's refusal and an unreachable server surface their own words", async () => {
  const badKey = fakeFetcher([[/\/tasks\?/, () => json(401, {})]]);
  await assert.rejects(gmiPairingLink(KEY, { apiBase: API, fetcher: badKey.fetcher }), /refused that key/);
  const refused = fakeFetcher([[/auth\/gmi$/, () => json(401, { error: "that key's GMI account does not run this FluffyBot" })]]);
  await assert.rejects(gmiPairingLink(KEY, { apiBase: API, fetcher: refused.fetcher }), /does not run this FluffyBot/);
  const unreachable = fakeFetcher([[/auth\/gmi$/, () => { throw new Error("reset"); }]]);
  await assert.rejects(gmiPairingLink(KEY, { apiBase: API, fetcher: unreachable.fetcher }), /server could not be reached/);
});
