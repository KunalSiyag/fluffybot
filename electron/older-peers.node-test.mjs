import assert from "node:assert/strict";
import test from "node:test";

import { asleepAnswer, BACKGROUND_HEADERS } from "./cloud-power.mjs";
import { askEnvironment } from "./environment-descriptor.mjs";
import { CONTROL_PLANE_SERVICES, isDesktopRelayToken, isInstallationCredential, isPagesToken } from "./upstream-credentials.mjs";

const body = "a".repeat(43);

test("the environment descriptor is asked where a server answers it now, then where an older server answers it", async () => {
  const asked = [];
  const older = await askEnvironment(async (path) => {
    asked.push(path);
    return path.startsWith("/.well-known/openmausbot/") ? { ok: true, status: 200, body: { environmentId: "e1" } } : { ok: false, status: 404, body: null };
  });
  assert.deepEqual(asked, ["/.well-known/fluffybot/environment", "/.well-known/openmausbot/environment"]);
  assert.equal(older.body.environmentId, "e1");

  asked.length = 0;
  await askEnvironment(async (path) => { asked.push(path); return { ok: true, status: 200 }; });
  assert.deepEqual(asked, ["/.well-known/fluffybot/environment"], "a current server is asked once");
  assert.deepEqual(await askEnvironment(async (path) => ({ ok: false, status: path.includes("/fluffybot/") ? 401 : 404 })), { ok: false, status: 401 },
    "when neither path has it, the current path's answer");
});

test("an HTTP error at the current path is tried at the older one; a server that does not answer is asked once", async () => {
  const older = await askEnvironment(async (path) => {
    if (path.includes("/fluffybot/")) throw Object.assign(new Error("Server request failed (404)"), { status: 404 });
    return { environmentId: "e2" };
  });
  assert.deepEqual(older, { environmentId: "e2" });
  await assert.rejects(askEnvironment(async (path) => { throw Object.assign(new Error(`no ${path}`), { status: 401 }); }), /no \/\.well-known\/fluffybot\/environment/);
  const asked = [];
  await assert.rejects(askEnvironment(async (path) => { asked.push(path); throw new TypeError("fetch failed"); }), /fetch failed/);
  assert.equal(asked.length, 1);
});

test("credentials the upstream Cloud and an earlier control plane issue are accepted, alongside this product's", () => {
  assert.equal(isDesktopRelayToken(`omb_xd_${body}`), true);
  assert.equal(isPagesToken(`omb_pd_${body}`), true);
  assert.equal(isDesktopRelayToken(`omb_pd_${body}`), false);
  assert.equal(isPagesToken(`omb_pd_${body}x`), false);
  for (const prefix of ["omb_install_", "fluffybot_install_"]) assert.equal(isInstallationCredential(`${prefix}${"b".repeat(22)}.${body}`), true, prefix);
  assert.equal(isInstallationCredential(`omb_install_${"b".repeat(21)}.${body}`), false);
  assert.equal(isInstallationCredential(42), false);
  assert.deepEqual(CONTROL_PLANE_SERVICES, ["fluffybot-control-plane", "openmausbot-control-plane"]);
});

test("My Cloud hears background requests under both header names, and its going-to-sleep answer is read under either", () => {
  assert.deepEqual({ ...BACKGROUND_HEADERS }, { "x-fluffybot-background": "1", "x-omb-background": "1" });
  const answer = (headers) => ({ status: 503, headers: new Headers(headers) });
  assert.equal(asleepAnswer(answer({ "x-omb-cloud-power": "asleep" })), true);
  assert.equal(asleepAnswer(answer({ "x-fluffybot-cloud-power": "asleep" })), true);
  assert.equal(asleepAnswer(answer({})), false);
  assert.equal(asleepAnswer({ status: 503 }), false);
});
