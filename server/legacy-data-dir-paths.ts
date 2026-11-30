import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, unlinkSync, type Dirent } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import { entryExists, legacyDataDirs, linkTo, MOVE_RECORD, readMoves, isRecord, writeMoves } from "./legacy-data-dir.ts";
import { INSTRUCTION_FILE, restorePaths } from "./workspace-backup-paths.ts";

const MAX_FILE_BYTES = 16 * 1024 ** 2;
const MAX_LINK_WALK = 200_000;
const SKIPPED_FOLDERS = new Set(["node_modules", ".git"]);

function readText(path: string): string | null {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && stat.size <= MAX_FILE_BYTES ? readFileSync(path, "utf8") : null;
  } catch { return null; }
}

/** `path` as it is written inside a JSON string: a Windows path's backslashes doubled. */
const asJsonText = (path: string): string => JSON.stringify(path).slice(1, -1);

function rewriteFiles(dataDir: string, from: string): string[] {
  const paths = restorePaths(from, dataDir);
  const changed: string[] = [];
  const changeJson = (name: string, change: (value: unknown) => void) => {
    const path = join(dataDir, name);
    const text = readText(path);
    if (text === null || !text.includes(asJsonText(from))) return;
    let value: unknown;
    try { value = JSON.parse(text); } catch { return; }
    const before = JSON.stringify(value);
    change(value);
    if (JSON.stringify(value) === before) return;
    writeFileAtomic(path, JSON.stringify(value, null, /^[[{]\r?\n/.test(text) ? 2 : undefined), { mode: lstatSync(path).mode & 0o777 });
    changed.push(name);
  };
  const changeText = (name: string) => {
    const path = join(dataDir, name);
    const text = readText(path);
    if (text === null || !text.includes(from)) return;
    const next = paths.text(text);
    if (next === text) return;
    writeFileAtomic(path, next, { mode: lstatSync(path).mode & 0o777 });
    changed.push(name);
  };
  const list = (path: string): Dirent[] => {
    try { return readdirSync(join(dataDir, path), { withFileTypes: true }); } catch { return []; }
  };

  changeJson("bots.json", (value) => {
    if (Array.isArray(value)) for (const bot of value) if (isRecord(bot)) {
      paths.definitions(bot, String(bot.id));
      if (typeof bot.soul === "string") bot.soul = paths.text(bot.soul);
    }
  });
  changeJson("groups.json", (value) => {
    paths.definitions(value);
    if (Array.isArray(value)) for (const group of value) if (isRecord(group) && typeof group.bulletin === "string") group.bulletin = paths.text(group.bulletin);
  });
  changeJson("routines.json", (value) => {
    paths.definitions(value);
    if (isRecord(value) && Array.isArray(value.routines)) {
      for (const routine of value.routines) if (isRecord(routine) && typeof routine.prompt === "string") routine.prompt = paths.text(routine.prompt);
    }
  });
  for (const entry of list("")) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || ["bots.json", "groups.json", "routines.json", MOVE_RECORD].includes(entry.name)) continue;
    if (/^messages-[^/]+\.json$/.test(entry.name)) {
      changeJson(entry.name, (value) => {
        const messages = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.messages) ? value.messages : [];
        for (const message of messages) paths.message(message);
      });
    } else {
      changeJson(entry.name, (value) => paths.definitions(value));
    }
  }
  const instructions: string[] = [];
  for (const bot of list("bots")) if (bot.isDirectory()) instructions.push(`bots/${bot.name}/SOUL.md`);
  const memory = (path: string): void => {
    for (const entry of list(path)) {
      if (entry.isDirectory()) memory(`${path}/${entry.name}`);
      else if (entry.isFile()) instructions.push(`${path}/${entry.name}`);
    }
  };
  for (const workspace of list("workspaces")) {
    if (!workspace.isDirectory()) continue;
    instructions.push(`workspaces/${workspace.name}/MEMORY.md`);
    memory(`workspaces/${workspace.name}/memory`);
  }
  for (const path of instructions) if (INSTRUCTION_FILE.test(path)) changeText(path);
  if (rewriteMessages(join(dataDir, "messages.db"), from, paths)) changed.push("messages.db");
  return changed;
}

function rewriteMessages(dbPath: string, from: string, paths: ReturnType<typeof restorePaths>): boolean {
  if (!existsSync(dbPath)) return false;
  const db = new DatabaseSync(dbPath);
  let changed = false;
  try {
    db.exec("BEGIN");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name)));
    if (tables.has("messages")) {
      const update = db.prepare("UPDATE messages SET json = ?, text = ? WHERE thread_id = ? AND id = ?");
      for (const row of db.prepare("SELECT thread_id, id, json FROM messages WHERE instr(json, ?) > 0").all(asJsonText(from))) {
        const message: unknown = JSON.parse(String(row.json));
        paths.message(message);
        const json = JSON.stringify(message);
        if (json === row.json) continue;
        update.run(json, isRecord(message) && typeof message.text === "string" ? message.text : null, row.thread_id, row.id);
        changed = true;
      }
    }
    if (tables.has("chat_followups")) {
      const update = db.prepare("UPDATE chat_followups SET payload = ? WHERE id = ?");
      for (const row of db.prepare("SELECT id, payload FROM chat_followups WHERE instr(payload, ?) > 0").all(asJsonText(from))) {
        const payload: unknown = JSON.parse(String(row.payload));
        paths.message(payload);
        const json = JSON.stringify(payload);
        if (json === row.payload) continue;
        update.run(json, row.id);
        changed = true;
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally { db.close(); }
  return changed;
}

/** Links inside the data folder that name a path in the old folder are made again to name the same path in this one. */
function relink(dataDir: string, from: string): number {
  let seen = 0, relinked = 0;
  const walk = (folder: string): void => {
    let entries: Dirent[];
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++seen > MAX_LINK_WALK) return;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name)) walk(path);
        continue;
      }
      if (!entry.isSymbolicLink()) continue;
      let target: string;
      try { target = readlinkSync(path); } catch { continue; }
      if (target !== from && !target.startsWith(`${from}/`) && !target.startsWith(`${from}\\`)) continue;
      const next = join(dataDir, target.slice(from.length));
      try {
        unlinkSync(path);
        symlinkSync(next, path, process.platform === "win32" ? "junction" : undefined);
        relinked += 1;
      } catch (error) {
        console.warn(`[data-folder] could not remake the link ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  walk(dataDir);
  return relinked;
}

/**
 * After an earlier version's data folder was moved to `dataDir` (by adoptLegacyDataDir, the desktop app or a box's
 * launcher, each of which leaves a link at the old path), rebases the absolute paths the folder's files store from the
 * old folder to this one, once. Call it while holding the data folder's lease, before anything loads app state.
 * Never throws: a failure leaves paths that still resolve through the old path's link.
 */
export function rewriteLegacyDataDirPaths(dataDir: string): string[] {
  try {
    const own = realpathSync(dataDir);
    const moves = readMoves(dataDir);
    for (const from of legacyDataDirs(dataDir)) {
      if (moves.some((move) => move.from === from)) continue;
      try {
        if (lstatSync(from).isSymbolicLink() && realpathSync(from) === own) moves.push({ from, pathsRewritten: false });
      } catch {}
    }
    const pending = moves.filter((move) => !move.pathsRewritten);
    if (!pending.length) return [];
    const changed: string[] = [];
    for (const move of pending) {
      if (!entryExists(move.from) && dirname(move.from) === dirname(resolve(dataDir))) {
        try { linkTo(dataDir, move.from); } catch {}
      }
      changed.push(...rewriteFiles(resolve(dataDir), move.from));
      const relinked = relink(resolve(dataDir), move.from);
      move.pathsRewritten = true;
      console.log(`[data-folder] rebased paths from ${move.from} in ${changed.length} files and ${relinked} links`);
    }
    writeMoves(dataDir, moves);
    return changed;
  } catch (error) {
    console.error(`[data-folder] rebasing stored paths stopped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}
