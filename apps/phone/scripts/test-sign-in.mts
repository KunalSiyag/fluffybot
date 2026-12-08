import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The native modules the store imports, as small fakes whose storage and config the tests own. */
const NATIVE: Record<string, string> = {
  "expo-secure-store": `
    const values = () => globalThis.phoneFake.secure;
    export const getItemAsync = async (key) => values().get(key) ?? null;
    export const setItemAsync = async (key, value) => { values().set(key, value); };
    export const deleteItemAsync = async (key) => { values().delete(key); };`,
  "@react-native-async-storage/async-storage": `
    const values = () => globalThis.phoneFake.plain;
    export default {
      getItem: async (key) => values().get(key) ?? null,
      setItem: async (key, value) => { values().set(key, value); },
      removeItem: async (key) => { values().delete(key); },
    };`,
  "expo-constants": "export default { get expoConfig() { return null; } };",
  "expo-file-system/legacy": "export const FileSystemUploadType = {}; export const uploadAsync = async () => { throw new Error('no uploads here'); };",
  react: "export const useSyncExternalStore = () => { throw new Error('no React here'); };",
  "react-native": "export const AppState = { addEventListener: () => ({ remove() {} }) };",
  "react-native-sse": "export default class EventSource { addEventListener() {} close() {} }",
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in NATIVE) return { url: `phone-fake:${specifier}`, shortCircuit: true };
    try {
      return next(specifier, context);
    } catch (error) {
      if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
  load(url, context, next) {
    if (url.startsWith("phone-fake:")) return { format: "module", source: NATIVE[url.slice("phone-fake:".length)], shortCircuit: true };
    return next(url, context);
  },
});

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const { GMI_AGENTS_API } = await import(pathToFileURL(join(src, "gmi-fluffybot.generated.ts")).href);

const BOX = "https://ct-box-web.caas.test";
const OTHER = "https://ct-other-web.caas.test";
const KEY = "gmi-test-key-0123456789";
const SESSION_KEY = "fluffybot.session";
const GMI_KEY = "fluffybot.gmi-key";
const MINUTE = 60_000;

type Reply = Response | "offline";
type Route = (url: URL, init: RequestInit | undefined) => Reply | undefined;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const html = (status = 200) => new Response("<html><body>Sign in to the Wi-Fi</body></html>", { status, headers: { "content-type": "text/html" } });
const bots = (name: string) => json(200, { bots: [{ id: "b1", threadId: "t1", name, title: "", color: "#5B6CFF", avatarUrl: null, unread: false }] });
const gmiTask = (status: string, endpoint = BOX) => ({ id: "task-1", task_status: status, endpoint_url: `${endpoint}/`, deployment_slug: "fluffybot-app-14", display_name: "fluffybot" });
const paired = (token: string) => json(200, { token, session: { id: token, label: "FluffyBot phone", scopes: ["user"] }, environment: { label: "Home" } });

/** A healthy FluffyBot at `origin` that knows the session tokens in `tokens`. */
function server(origin: string, tokens: Set<string>, next = { token: "fluffybot_sess_new" }): Route {
  return (url, init) => {
    if (url.origin !== origin) return undefined;
    const token = String((init?.headers as Record<string, string> | undefined)?.authorization ?? "").replace(/^Bearer /, "");
    switch (url.pathname) {
      case "/.well-known/fluffybot/environment":
        return json(200, { environmentId: "env-1" });
      case "/api/auth/gmi":
        return json(200, { code: "PAIR-1" });
      case "/api/auth/pair":
        tokens.add(next.token);
        return paired(next.token);
      case "/api/auth/session":
        return tokens.has(token) ? json(200, { kind: "session", scopes: ["user"] }) : json(401, { error: "Sign in again." });
      case "/api/bots":
        return tokens.has(token) ? bots("Fluffy") : json(401, { error: "Sign in again." });
      default:
        return json(404, {});
    }
  };
}

function gmiTasks(...tasks: Array<Record<string, unknown>>): Route {
  return (url) => (url.href.startsWith(`${GMI_AGENTS_API}/tasks`) ? json(200, { items: tasks }) : undefined);
}

let instance = 0;

/** A fresh copy of the store on a phone whose keychain holds `secure`, with every request answered by `routes`. */
async function phone(secure: Record<string, string>, ...routes: Route[]) {
  const fake = { secure: new Map(Object.entries(secure)), plain: new Map<string, string>(), routes, requests: [] as string[] };
  (globalThis as { phoneFake?: unknown }).phoneFake = fake;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    fake.requests.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
    for (const route of fake.routes) {
      const reply = route(url, init);
      if (reply === "offline") throw new TypeError("Network request failed");
      if (reply) return reply;
    }
    throw new TypeError("Network request failed");
  }) as typeof fetch;
  instance += 1;
  const store = await import(`${pathToFileURL(join(src, "store.ts")).href}?phone=${instance}`);
  return { store, fake, state: () => store.getState() };
}

const offline: Route = () => "offline";
const savedSession = (origin = BOX, token = "fluffybot_sess_old", extra: Record<string, unknown> = {}) =>
  JSON.stringify({ origin, token, serverName: "Home", sessionLabel: "FluffyBot phone", ...extra });

/** Lets every pending fetch and promise chain finish; timers are mocked, so nothing waits on the clock. */
async function settle() {
  for (let round = 0; round < 60; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function later(ms: number) {
  mock.timers.tick(ms);
  await settle();
}

async function signOutLog(plain: Map<string, string>) {
  const { forcedSignOuts, readSignOuts } = await import(pathToFileURL(join(src, "sign-outs.ts")).href);
  const log = await readSignOuts({ get: async (key: string) => plain.get(key) ?? null, set: async () => {}, remove: async () => {} });
  return { counts: log.counts, forced: forcedSignOuts(log) as number };
}

function assertSignedIn(state: { session: unknown; signInNotice: string }, why: string) {
  assert.notEqual(state.session, null, `${why}: the phone was signed out ("${state.signInNotice}")`);
  assert.equal(state.signInNotice, "");
}

test.beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-08T09:00:00Z") }));
test.afterEach(() => mock.timers.reset());

test("a phone paired with a code stays signed in when it starts with no network, and catches up when it is back", async () => {
  const tokens = new Set(["fluffybot_sess_old"]);
  const { store, fake, state } = await phone({ [SESSION_KEY]: savedSession() }, offline);
  await store.restoreSession();
  await settle();
  assertSignedIn(state(), "no network at start");
  assert.equal(state().reconnecting, true);
  assert.ok(fake.secure.has(SESSION_KEY));

  fake.routes = [server(BOX, tokens)];
  await later(5_000);
  assert.equal(state().reconnecting, false);
  assert.deepEqual(state().bots.map((bot: { name: string }) => bot.name), ["Fluffy"]);
  await store.signOut();
});

test("a phone paired with a code stays signed in when a page answers 200 with HTML instead of the server", async () => {
  const { store, state } = await phone({ [SESSION_KEY]: savedSession() }, () => html());
  await store.restoreSession();
  await settle();
  assertSignedIn(state(), "an HTML page answered");
  assert.equal(state().reconnecting, true);
  await store.signOut();
});

test("a 401 from a page on another origin does not end the sign-in", async () => {
  const portal = () => {
    const reply = json(401, { error: "log in to the Wi-Fi" });
    Object.defineProperty(reply, "url", { value: "https://portal.wifi.test/login" });
    return reply;
  };
  const { store, state } = await phone({ [SESSION_KEY]: savedSession() }, portal);
  await store.restoreSession();
  await settle();
  assertSignedIn(state(), "a captive portal said 401");
  await store.signOut();
});

test("a phone paired with a code is signed out when its own server says the session is gone, and the log says why", async () => {
  const { store, fake, state } = await phone({ [SESSION_KEY]: savedSession() }, server(BOX, new Set()));
  await store.restoreSession();
  await settle();
  assert.equal(state().session, null);
  assert.match(state().signInNotice, /signed out/);
  assert.ok(!fake.secure.has(SESSION_KEY));
  assert.deepEqual(await signOutLog(fake.plain), { counts: { "session-ended": 1 }, forced: 1 });
});

for (const status of ["stopping", "pausing", "paused", "error", null]) {
  test(`a phone signed in with its key keeps its session and key while GMI lists the box as ${status ?? "gone"}`, async () => {
    const tokens = new Set(["fluffybot_sess_old"]);
    const { store, fake, state } = await phone(
      { [SESSION_KEY]: savedSession(), [GMI_KEY]: KEY },
      gmiTasks(...(status ? [gmiTask(status)] : [])),
      (url) => (url.origin === BOX ? "offline" : undefined),
    );
    await store.restoreSession();
    await settle();
    assertSignedIn(state(), `GMI lists the box as ${status ?? "gone"}`);
    assert.equal(fake.secure.get(GMI_KEY), KEY);
    assert.equal(state().hasSavedKey, true);
    assert.equal(state().reconnecting, true);

    fake.routes = [gmiTasks(gmiTask("running")), server(BOX, tokens)];
    await later(5_000);
    assert.equal(state().reconnecting, false);
    assert.equal(state().session.token, "fluffybot_sess_old", "the box came back with the same session");
    await store.signOut();
  });
}

test("a box that stays gone for more than two minutes signs the phone out, keeping the key for Start my FluffyBot", async () => {
  const { store, fake, state } = await phone(
    { [SESSION_KEY]: savedSession(), [GMI_KEY]: KEY },
    gmiTasks(),
    (url) => (url.origin === BOX ? "offline" : undefined),
  );
  await store.restoreSession();
  await settle();
  for (let waited = 0; waited < 2 * MINUTE && state().session; waited += 5_000) await later(5_000);
  assertSignedIn(state(), "two minutes is not yet enough");
  for (let waited = 0; waited < 3 * MINUTE && state().session; waited += 5_000) await later(5_000);
  assert.equal(state().session, null);
  assert.match(state().signInNotice, /not running/);
  assert.equal(fake.secure.get(GMI_KEY), KEY);
  assert.equal(state().hasSavedKey, true);
});

test("short restarts hours apart do not add up to a sign-out", async () => {
  const tokens = new Set(["fluffybot_sess_old"]);
  const down: Route[] = [gmiTasks(), (url) => (url.origin === BOX ? "offline" : undefined)];
  const up: Route[] = [gmiTasks(gmiTask("running")), server(BOX, tokens)];
  const { store, fake, state } = await phone({ [SESSION_KEY]: savedSession(), [GMI_KEY]: KEY }, ...up);
  await store.restoreSession();
  await settle();
  for (let restart = 0; restart < 4; restart += 1) {
    fake.routes = down;
    await store.refreshBots();
    await settle();
    fake.routes = up;
    await later(5_000);
    assert.equal(state().reconnecting, false);
    await later(60 * MINUTE);
  }
  assertSignedIn(state(), "four short restarts over four hours");
  await store.signOut();
});

test("a transient GMI 401 keeps the session and the key", async () => {
  const tokens = new Set<string>();
  let refusals = 1;
  const flakyGmi: Route = (url) => {
    if (!url.href.startsWith(GMI_AGENTS_API)) return undefined;
    if (refusals > 0) {
      refusals -= 1;
      return json(401, { error: "unauthorized" });
    }
    return json(200, { items: [gmiTask("running")] });
  };
  const { store, fake, state } = await phone({ [SESSION_KEY]: savedSession(), [GMI_KEY]: KEY }, flakyGmi, server(BOX, tokens));
  await store.restoreSession();
  await settle();
  assertSignedIn(state(), "GMI said 401 once");
  assert.equal(fake.secure.get(GMI_KEY), KEY);
  await later(5_000);
  assert.equal(state().session.token, "fluffybot_sess_new", "the key signed the phone back in");
  assert.equal(state().reconnecting, false);
  await store.signOut();
});

test("a GMI key refused again and again for more than two minutes is forgotten", async () => {
  const refused: Route = (url) => (url.href.startsWith(GMI_AGENTS_API) ? json(401, { error: "unauthorized" }) : undefined);
  const { store, fake, state } = await phone({ [SESSION_KEY]: savedSession(), [GMI_KEY]: KEY }, refused, server(BOX, new Set()));
  await store.restoreSession();
  await settle();
  for (let waited = 0; waited < 6 * MINUTE && state().session; waited += 5_000) await later(5_000);
  assert.equal(state().session, null);
  assert.match(state().signInNotice, /new key/);
  assert.ok(!fake.secure.has(GMI_KEY));
  assert.ok(Date.now() - Date.parse("2026-12-08T09:00:00Z") > 2 * MINUTE);
});

test("a box that restarts between /api/auth/gmi and /api/auth/pair does not cost the key", async () => {
  const tokens = new Set<string>();
  let restarted = true;
  const restarting: Route = (url) => {
    if (url.origin === BOX && url.pathname === "/api/auth/pair" && restarted) {
      restarted = false;
      return json(401, { error: "That pairing code has expired." });
    }
    return undefined;
  };
  const { store, fake, state } = await phone(
    { [SESSION_KEY]: savedSession(), [GMI_KEY]: KEY },
    gmiTasks(gmiTask("running")),
    restarting,
    server(BOX, tokens),
  );
  await store.restoreSession();
  await settle();
  assertSignedIn(state(), "the pairing code died with the restart");
  assert.equal(fake.secure.get(GMI_KEY), KEY);
  await later(5_000);
  assert.equal(state().session.token, "fluffybot_sess_new");
  await store.signOut();
});

test("pairing with a code keeps the GMI key already saved on the phone", async () => {
  const { store, fake, state } = await phone({ [GMI_KEY]: KEY }, server(OTHER, new Set(), { token: "fluffybot_sess_code" }));
  await store.restoreSession();
  await store.signInWithCode(OTHER, "PAIR-2");
  await settle();
  assert.equal(state().session.token, "fluffybot_sess_code");
  assert.equal(fake.secure.get(GMI_KEY), KEY);
  assert.equal(state().hasSavedKey, true);
  await store.signOut();
});

test("a code sign-in whose server is unreachable waits for it rather than moving to the key's FluffyBot", async () => {
  const { store, fake, state } = await phone(
    { [SESSION_KEY]: savedSession(OTHER, "fluffybot_sess_code", { signedInWith: "code" }), [GMI_KEY]: KEY },
    gmiTasks(gmiTask("running")),
    server(BOX, new Set()),
  );
  await store.restoreSession();
  await settle();
  assert.equal(state().session.origin, OTHER);
  assert.ok(!fake.requests.some((request: string) => request.includes(BOX)), "it did not sign in to the key's FluffyBot");
  await store.signOut();
});

test("signing out yourself is logged, and is not counted as forced", async () => {
  const { store, fake } = await phone({ [SESSION_KEY]: savedSession() }, server(BOX, new Set(["fluffybot_sess_old"])));
  await store.restoreSession();
  await settle();
  await store.signOut();
  assert.deepEqual(await signOutLog(fake.plain), { counts: { "signed-out": 1 }, forced: 0 });
});

test("the sign-out log keeps counts for good and only the latest sign-outs, and reads as forced sign-outs per week", async () => {
  const { forcedSignOutsPerWeek, readSignOuts, recordSignOut, RECENT_SIGN_OUTS } = await import(pathToFileURL(join(src, "sign-outs.ts")).href);
  const values = new Map<string, string>();
  const store = { get: async (key: string) => values.get(key) ?? null, set: async (key: string, value: string) => { values.set(key, value); }, remove: async () => {} };
  const start = Date.parse("2026-12-01T00:00:00Z");
  for (let index = 0; index < RECENT_SIGN_OUTS + 5; index += 1) await recordSignOut(store, index % 5 === 0 ? "signed-out" : "session-ended", start + index * MINUTE);
  const log = await readSignOuts(store);
  assert.equal(log.since, start);
  assert.deepEqual(log.counts, { "signed-out": 5, "session-ended": 20 });
  assert.equal(log.recent.length, RECENT_SIGN_OUTS);
  assert.equal(log.recent.at(-1).at, start + (RECENT_SIGN_OUTS + 4) * MINUTE);
  assert.equal(forcedSignOutsPerWeek(log, start + 14 * 24 * 60 * MINUTE), 10);
  assert.equal(forcedSignOutsPerWeek(log, start + MINUTE), 20, "a log younger than a week counts as one week");

  values.set("fluffybot.sign-outs.v1", "not json");
  assert.deepEqual((await readSignOuts(store, start)).counts, {});
});
