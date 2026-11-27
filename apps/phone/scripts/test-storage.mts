import assert from "node:assert/strict";
import { test } from "node:test";
import { appModule } from "./app-modules.mts";

const { adoptLegacyStorage, forgetStored, PLAIN_NAMES, SECURE_NAMES, storageKey, takeStored } = await appModule("stored-keys.ts");

function memory(initial: Record<string, string> = {}, broken: string[] = []) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: async (key: string) => {
      if (broken.includes(key)) throw new Error("the keychain could not read it");
      return values.get(key) ?? null;
    },
    set: async (key: string, value: string) => { values.set(key, value); },
    remove: async (key: string) => { values.delete(key); },
  };
}

const SESSION = JSON.stringify({ origin: "https://ct-home-web.caas.test", token: "fluffybot_sess_x", serverName: "Home", sessionLabel: "Dotbox phone" });

test("keeps the current names in the fluffybot namespace", () => {
  assert.equal(storageKey(SECURE_NAMES.session), "fluffybot.session");
  assert.equal(storageKey(SECURE_NAMES.gmiKey), "fluffybot.gmi-key");
  assert.equal(storageKey(PLAIN_NAMES.computerLeases), "fluffybot.computer.leases.v1");
  assert.equal(storageKey(PLAIN_NAMES.timeZoneAuto), "fluffybot.tz-auto");
});

test("a phone the Dotbox app signed in keeps its sign-in, GMI key, computer holds and time zone setting", async () => {
  const secure = memory({ "dotbox.session": SESSION, "dotbox.gmi-key": "gmi-old-key-0123456789" });
  const plain = memory({ "dotbox.computer.leases.v1": "{\"bot-1\":\"lease-1\"}", "dotbox.tz-auto": "1" });
  await adoptLegacyStorage(secure, plain);
  assert.equal(secure.values.get("fluffybot.session"), SESSION);
  assert.equal(secure.values.get("fluffybot.gmi-key"), "gmi-old-key-0123456789");
  assert.equal(plain.values.get("fluffybot.computer.leases.v1"), "{\"bot-1\":\"lease-1\"}");
  assert.equal(plain.values.get("fluffybot.tz-auto"), "1");
  assert.equal(secure.values.get("dotbox.gmi-key"), "gmi-old-key-0123456789", "the older server's copy of the app still finds it");
});

test("a value already under the current key wins over the earlier one", async () => {
  const secure = memory({ "fluffybot.gmi-key": "gmi-new-key-0123456789", "dotbox.gmi-key": "gmi-old-key-0123456789" });
  await adoptLegacyStorage(secure, memory());
  assert.equal(secure.values.get("fluffybot.gmi-key"), "gmi-new-key-0123456789");
});

test("one value the keychain cannot read does not keep the others from moving or the app from starting", async () => {
  const secure = memory({ "dotbox.session": SESSION, "dotbox.gmi-key": "gmi-old-key-0123456789" }, ["dotbox.session"]);
  await adoptLegacyStorage(secure, memory());
  assert.equal(secure.values.get("fluffybot.session"), undefined);
  assert.equal(secure.values.get("fluffybot.gmi-key"), "gmi-old-key-0123456789");
});

test("signing out forgets the sign-in under every name, so the next start brings nothing back", async () => {
  const secure = memory({ "dotbox.session": SESSION, "dotbox.gmi-key": "gmi-old-key-0123456789" });
  const plain = memory();
  await adoptLegacyStorage(secure, plain);
  await forgetStored(secure, SECURE_NAMES.session);
  await forgetStored(secure, SECURE_NAMES.gmiKey);
  await adoptLegacyStorage(secure, plain);
  assert.deepEqual([...secure.values.keys()], []);
});

test("a sign-in kept outside the keychain, by this release or the Dotbox one, is taken once", async () => {
  const plain = memory({ "dotbox.session.v1": SESSION });
  assert.equal(await takeStored(plain, PLAIN_NAMES.unsecuredSession), SESSION);
  assert.deepEqual([...plain.values.keys()], []);
  assert.equal(await takeStored(plain, PLAIN_NAMES.unsecuredSession), null);
  const both = memory({ "fluffybot.session.v1": "current", "dotbox.session.v1": SESSION });
  assert.equal(await takeStored(both, PLAIN_NAMES.unsecuredSession), "current");
  assert.deepEqual([...both.values.keys()], []);
});
