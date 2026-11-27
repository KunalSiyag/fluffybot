import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** In a settings folder carried over from an earlier name: that name, under which the folder's keys are sealed. */
export const KEY_STORE_NAME_FILE = "key-store-name.json";
/** Where keys the OS key store would not open are kept, unread, when they are asked for again. */
export const UNREADABLE_KEYS_DIR = "keys-not-opened";

/** Chromium's single-instance lock and caches it rebuilds: never carried, so the copy cannot point at the earlier app. */
const NOT_CARRIED = new Set([
  "SingletonLock", "SingletonSocket", "SingletonCookie",
  "Cache", "Code Cache", "GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "GrShaderCache", "ShaderCache",
]);

/** What may already be in the settings folder when the main script starts: Electron 43.7 creates it, empty, before. */
const MADE_AT_STARTUP = new Set(["Crashpad"]);

export class UserDataInUseError extends Error {
  name = "UserDataInUseError";
}

function isFresh(folder) {
  try {
    return fs.readdirSync(folder).every((entry) => MADE_AT_STARTUP.has(entry));
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

function exists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function isFolder(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** Electron 43.7 (Chromium 150) on Linux and macOS: while the app runs, SingletonLock is a link to `<hostname>-<pid>`. */
function runningPid(folder, hostname) {
  let target;
  try {
    target = fs.readlinkSync(path.join(folder, "SingletonLock"));
  } catch {
    return null;
  }
  const split = target.lastIndexOf("-");
  const pid = Number(target.slice(split + 1));
  if (split <= 0 || target.slice(0, split) !== hostname || !Number.isSafeInteger(pid) || pid <= 0) return null;
  return processIsAlive(pid) ? pid : null;
}

/** The earlier name a settings folder's keys are sealed under, or null when they are under the current one. */
export function keyStoreName(userData) {
  try {
    const name = JSON.parse(fs.readFileSync(path.join(userData, KEY_STORE_NAME_FILE), "utf8"))?.name;
    return typeof name === "string" && name.trim() ? name : null;
  } catch {
    return null;
  }
}

/**
 * Gives `<appData>/<name>` the settings folder of the newest of `legacyNames` that has one, when it has none yet (or only
 * the empty one Electron made). It is a copy, so the earlier app keeps its own; the copy records the name its keys were
 * sealed under. Returns the name it copied from, or null. Throws UserDataInUseError while that app is running, so the
 * copy never misses its last writes.
 */
export function carryUserData({ appData, name, legacyNames, hostname = os.hostname() }) {
  const target = path.join(appData, name);
  if (!isFresh(target)) return null;
  const from = legacyNames.find((legacy) => isFolder(path.join(appData, legacy)));
  if (from === undefined) return null;
  const source = path.join(appData, from);
  const pid = runningPid(source, hostname);
  if (pid !== null) throw new UserDataInUseError(`${from} is still running (process ${pid}).`);
  const sealedUnder = keyStoreName(source) ?? from;
  const temporary = `${target}.carrying-${process.pid}`;
  fs.rmSync(temporary, { recursive: true, force: true });
  try {
    fs.cpSync(source, temporary, {
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      filter: (file) => path.dirname(file) !== source || !NOT_CARRIED.has(path.basename(file)),
    });
    fs.writeFileSync(path.join(temporary, KEY_STORE_NAME_FILE), `${JSON.stringify({ name: sealedUnder })}\n`, { mode: 0o600 });
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return from;
}

/**
 * For a carried folder whose keys the OS key store would not open under their earlier name: moves `files` aside, kept
 * as they are, so the app starts with no saved keys and asks for each again once, instead of never being able to save
 * one. Returns the files it moved.
 */
export function setAsideUnreadableKeys(userData, files) {
  const keep = path.join(userData, UNREADABLE_KEYS_DIR);
  const moved = [];
  for (const file of files) {
    const from = path.join(userData, file);
    if (!exists(from)) continue;
    fs.mkdirSync(keep, { recursive: true, mode: 0o700 });
    fs.renameSync(from, path.join(keep, file));
    moved.push(file);
  }
  return moved;
}
