import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { carryUserData, keyStoreName, setAsideUnreadableKeys, UNREADABLE_KEYS_DIR, UserDataInUseError } from "./user-data-carry.mjs";
import { LEGACY_DESKTOP_APP_NAMES } from "./legacy-names.generated.mjs";

const roots = [];
test.afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** An app-data folder with the settings an earlier version (Dotbox) left: sealed stores, browser storage, a cache. */
function appDataWithDotbox() {
  const appData = mkdtempSync(path.join(os.tmpdir(), "fluffybot-user-data-"));
  roots.push(appData);
  const dotbox = path.join(appData, "Dotbox");
  mkdirSync(path.join(dotbox, "Local Storage", "leveldb"), { recursive: true });
  mkdirSync(path.join(dotbox, "Cache", "Cache_Data"), { recursive: true });
  writeFileSync(path.join(dotbox, "credentials.bin"), "v11 sealed");
  writeFileSync(path.join(dotbox, "environments.json"), "{}");
  writeFileSync(path.join(dotbox, "Local Storage", "leveldb", "000003.log"), "omb-drafts");
  writeFileSync(path.join(dotbox, "Cache", "Cache_Data", "index"), "cache");
  return { appData, dotbox, fluffybot: path.join(appData, "FluffyBot") };
}

async function exitedPid() {
  const child = spawn(process.execPath, ["--eval", "process.exit(0)"], { stdio: "ignore" });
  await new Promise((resolve) => child.once("close", resolve));
  return child.pid;
}

test("the earlier name the settings folder had is Dotbox", () => {
  assert.deepEqual([...LEGACY_DESKTOP_APP_NAMES], ["Dotbox"]);
});

test("the first start copies Dotbox's settings folder, keys and browser storage included, and leaves Dotbox's as it was", () => {
  const { appData, dotbox, fluffybot } = appDataWithDotbox();
  symlinkSync(`${os.hostname()}-999999999`, path.join(dotbox, "SingletonLock"));
  assert.equal(carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }), "Dotbox");
  assert.equal(readFileSync(path.join(fluffybot, "credentials.bin"), "utf8"), "v11 sealed");
  assert.equal(readFileSync(path.join(fluffybot, "Local Storage", "leveldb", "000003.log"), "utf8"), "omb-drafts");
  assert.equal(keyStoreName(fluffybot), "Dotbox", "the copy says which name its keys were sealed under");
  assert.equal(existsSync(path.join(fluffybot, "Cache")), false, "caches are rebuilt, not copied");
  assert.throws(() => lstatSync(path.join(fluffybot, "SingletonLock")), /ENOENT/, "the lock never points at the earlier app");
  assert.equal(readFileSync(path.join(dotbox, "credentials.bin"), "utf8"), "v11 sealed");
  assert.equal(readlinkSync(path.join(dotbox, "SingletonLock")), `${os.hostname()}-999999999`);
  assert.equal(keyStoreName(dotbox), null);
  assert.deepEqual(readdirNames(appData), ["Dotbox", "FluffyBot"], "no half-made copy is left beside them");
});

test("a settings folder that exists already is never replaced", () => {
  const { appData, fluffybot } = appDataWithDotbox();
  mkdirSync(fluffybot);
  writeFileSync(path.join(fluffybot, "credentials.bin"), "new");
  assert.equal(carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }), null);
  assert.equal(readFileSync(path.join(fluffybot, "credentials.bin"), "utf8"), "new");
  assert.equal(keyStoreName(fluffybot), null);
});

test("the empty folder Electron makes before the app's code runs counts as none", () => {
  const { appData, fluffybot } = appDataWithDotbox();
  mkdirSync(fluffybot);
  assert.equal(carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }), "Dotbox");
  assert.equal(readFileSync(path.join(fluffybot, "credentials.bin"), "utf8"), "v11 sealed");
});

test("with nothing from an earlier version there is nothing to copy", () => {
  const appData = mkdtempSync(path.join(os.tmpdir(), "fluffybot-user-data-"));
  roots.push(appData);
  assert.equal(carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }), null);
  assert.equal(existsSync(path.join(appData, "FluffyBot")), false);
});

test("while Dotbox is still running nothing is copied, so its last writes are never left behind", () => {
  const { appData, dotbox, fluffybot } = appDataWithDotbox();
  symlinkSync(`${os.hostname()}-${process.pid}`, path.join(dotbox, "SingletonLock"));
  assert.throws(() => carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }),
    (error) => error instanceof UserDataInUseError && error.message.includes(`process ${process.pid}`));
  assert.equal(existsSync(fluffybot), false);
});

test("a lock Dotbox left when it stopped, or one from another computer, does not hold the copy up", async () => {
  const { appData, dotbox, fluffybot } = appDataWithDotbox();
  symlinkSync(`${os.hostname()}-${await exitedPid()}`, path.join(dotbox, "SingletonLock"));
  assert.equal(carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }), "Dotbox");
  rmSync(fluffybot, { recursive: true });
  unlinkSync(path.join(dotbox, "SingletonLock"));
  symlinkSync(`another-computer-${process.pid}`, path.join(dotbox, "SingletonLock"));
  assert.equal(carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES }), "Dotbox");
});

test("a folder that was itself carried keeps the name its keys were first sealed under", () => {
  const { appData, dotbox, fluffybot } = appDataWithDotbox();
  writeFileSync(path.join(dotbox, "key-store-name.json"), JSON.stringify({ name: "OpenMausBot" }));
  carryUserData({ appData, name: "FluffyBot", legacyNames: LEGACY_DESKTOP_APP_NAMES });
  assert.equal(keyStoreName(fluffybot), "OpenMausBot");
});

test("keys the key store will not open are set aside, kept as they are, so each is asked for again", () => {
  const { dotbox } = appDataWithDotbox();
  writeFileSync(path.join(dotbox, "cloud-account.bin"), "v11 cloud");
  assert.deepEqual(setAsideUnreadableKeys(dotbox, ["credentials.bin", "cloud-account.bin", "company-connection.bin"]), ["credentials.bin", "cloud-account.bin"]);
  assert.equal(existsSync(path.join(dotbox, "credentials.bin")), false);
  assert.equal(readFileSync(path.join(dotbox, UNREADABLE_KEYS_DIR, "credentials.bin"), "utf8"), "v11 sealed");
  assert.equal(readFileSync(path.join(dotbox, UNREADABLE_KEYS_DIR, "cloud-account.bin"), "utf8"), "v11 cloud");
  assert.equal(readFileSync(path.join(dotbox, "environments.json"), "utf8"), "{}", "nothing else moves");
});

function readdirNames(folder) {
  return readdirSync(folder).sort();
}
