import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { adoptLegacyDataDir, defaultDataDir, existingDataDir } from "./legacy-data-dir.ts";
import { rewriteLegacyDataDirPaths } from "./legacy-data-dir-paths.ts";

const homes: string[] = [];
function home(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fluffybot-data-folder-")));
  homes.push(dir);
  return dir;
}
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function oldWorkspace(root: string, name = ".openmausbot"): string {
  const old = join(root, name);
  mkdirSync(join(old, "bots", "b1"), { recursive: true });
  mkdirSync(join(old, "workspaces", "b1", "memory"), { recursive: true });
  mkdirSync(join(old, "attachments"), { recursive: true });
  writeFileSync(join(old, "attachments", "note.txt"), "attached before the rename");
  writeFileSync(join(old, "config.json"), JSON.stringify({ instances: { claude: { config: { cli: `${old}/engines/claude/bin/claude` } } } }, null, 2));
  writeFileSync(join(old, "bots.json"), JSON.stringify([{ id: "b1", name: "Probe", cwd: `${old}/workspaces/b1`, tasks: [{ id: "t1", cwd: `${old}/task-workspaces/b1/t1` }], soul: `Notes live in ${old}/workspaces/b1.` }]));
  writeFileSync(join(old, "routines.json"), JSON.stringify({ routines: [{ id: "r1", prompt: `Read ${old}/workspaces/b1/MEMORY.md and summarise.`, runOn: "maus" }], runs: [] }));
  writeFileSync(join(old, "lent-computers.json"), JSON.stringify({ items: [{ path: `${old}/vm-home`, other: "/elsewhere/.openmausbot-like" }] }));
  writeFileSync(join(old, "bots", "b1", "SOUL.md"), `You keep files in ${old}/workspaces/b1/files.\n`);
  writeFileSync(join(old, "workspaces", "b1", "MEMORY.md"), `- report at ${old}/workspaces/b1/report.md\n`);
  writeFileSync(join(old, "workspaces", "b1", "notes.md"), `untouched ${old}/x\n`);
  mkdirSync(join(old, "skills", "s1"), { recursive: true });
  mkdirSync(join(old, "claude-user-skills", ".claude"), { recursive: true });
  symlinkSync(join(old, "skills", "s1"), join(old, "claude-user-skills", ".claude", "skills"));
  const db = new DatabaseSync(join(old, "messages.db"));
  db.exec("CREATE TABLE messages (thread_id TEXT, id TEXT, json TEXT, text TEXT)");
  const attachment = { id: "m1", text: "see the file", fileAttachments: [{ path: `${old}/attachments/note.txt`, name: "note.txt" }] };
  db.prepare("INSERT INTO messages VALUES (?, ?, ?, ?)").run("th", "m1", JSON.stringify(attachment), attachment.text);
  db.prepare("INSERT INTO messages VALUES (?, ?, ?, ?)").run("th", "m2", JSON.stringify({ id: "m2", text: `I wrote ${old}/workspaces/b1/report.md` }), "chat text");
  db.close();
  return old;
}

describe("an earlier version's data folder", () => {
  it("is moved to the new folder, with a link left at the old path", () => {
    const root = home();
    const old = oldWorkspace(root);
    const data = defaultDataDir(root);
    expect(data).toBe(join(root, ".fluffybot"));
    expect(adoptLegacyDataDir(data)).toBe(old);
    expect(lstatSync(data).isDirectory()).toBe(true);
    expect(lstatSync(old).isSymbolicLink()).toBe(true);
    expect(realpathSync(old)).toBe(data);
    expect(readFileSync(join(old, "attachments", "note.txt"), "utf8")).toBe("attached before the rename");
    expect(adoptLegacyDataDir(data)).toBeNull();
  });

  it("moves a link to a folder on another disk as the link, and never a link left by an earlier move", () => {
    const root = home();
    const disk = oldWorkspace(home(), "elsewhere");
    symlinkSync(disk, join(root, ".openmausbot"));
    const data = defaultDataDir(root);
    expect(adoptLegacyDataDir(data)).toBe(join(root, ".openmausbot"));
    expect(realpathSync(data)).toBe(realpathSync(disk));
    expect(readFileSync(join(data, "attachments", "note.txt"), "utf8")).toBe("attached before the rename");
    const moved = home();
    symlinkSync(".fluffybot", join(moved, ".openmausbot"));
    expect(adoptLegacyDataDir(defaultDataDir(moved))).toBeNull();
  });

  it("moves the oldest name too, and prefers the newest when both exist", () => {
    const root = home();
    oldWorkspace(root, ".opengrokbot");
    expect(adoptLegacyDataDir(defaultDataDir(root))).toBe(join(root, ".opengrokbot"));
    const other = home();
    oldWorkspace(other, ".opengrokbot");
    oldWorkspace(other, ".openmausbot");
    expect(adoptLegacyDataDir(defaultDataDir(other))).toBe(join(other, ".openmausbot"));
    expect(lstatSync(join(other, ".opengrokbot")).isDirectory()).toBe(true);
  });

  it("is left alone when the new folder exists or the data folder has another name", () => {
    const root = home();
    const old = oldWorkspace(root);
    mkdirSync(join(root, ".fluffybot"));
    expect(adoptLegacyDataDir(join(root, ".fluffybot"))).toBeNull();
    expect(adoptLegacyDataDir(join(root, "custom-data"))).toBeNull();
    expect(adoptLegacyDataDir(old)).toBeNull();
    expect(lstatSync(old).isDirectory()).toBe(true);
  });

  it("is what a reader that must not move it reads until the server has moved it", () => {
    const root = home();
    expect(existingDataDir(root)).toBe(join(root, ".fluffybot"));
    const old = oldWorkspace(root);
    expect(existingDataDir(root)).toBe(old);
    adoptLegacyDataDir(defaultDataDir(root));
    expect(existingDataDir(root)).toBe(join(root, ".fluffybot"));
  });

  it("has the absolute paths its files store rebased once, while chat text keeps its paths", () => {
    const root = home();
    const old = oldWorkspace(root);
    const data = defaultDataDir(root);
    adoptLegacyDataDir(data);
    const changed = rewriteLegacyDataDirPaths(data);
    expect(changed).toEqual(expect.arrayContaining(["bots.json", "routines.json", "config.json", "lent-computers.json", "bots/b1/SOUL.md", "workspaces/b1/MEMORY.md", "messages.db"]));
    const bots = JSON.parse(readFileSync(join(data, "bots.json"), "utf8"));
    expect(bots[0].cwd).toBe(join(data, "workspaces", "b1"));
    expect(bots[0].tasks[0].cwd).toBe(join(data, "task-workspaces", "b1", "t1"));
    expect(bots[0].soul).toBe(`Notes live in ${join(data, "workspaces", "b1")}.`);
    expect(JSON.parse(readFileSync(join(data, "config.json"), "utf8")).instances.claude.config.cli).toBe(join(data, "engines", "claude", "bin", "claude"));
    expect(readFileSync(join(data, "config.json"), "utf8")).toMatch(/^\{\n {2}"/);
    const routines = JSON.parse(readFileSync(join(data, "routines.json"), "utf8"));
    expect(routines.routines[0]).toEqual({ id: "r1", prompt: `Read ${join(data, "workspaces", "b1", "MEMORY.md")} and summarise.`, runOn: "maus" });
    expect(JSON.parse(readFileSync(join(data, "lent-computers.json"), "utf8")).items[0]).toEqual({ path: join(data, "vm-home"), other: "/elsewhere/.openmausbot-like" });
    expect(readFileSync(join(data, "bots", "b1", "SOUL.md"), "utf8")).toBe(`You keep files in ${join(data, "workspaces", "b1", "files")}.\n`);
    expect(readFileSync(join(data, "workspaces", "b1", "MEMORY.md"), "utf8")).toBe(`- report at ${join(data, "workspaces", "b1", "report.md")}\n`);
    expect(readFileSync(join(data, "workspaces", "b1", "notes.md"), "utf8")).toBe(`untouched ${old}/x\n`);
    expect(readlinkSync(join(data, "claude-user-skills", ".claude", "skills"))).toBe(join(data, "skills", "s1"));
    const db = new DatabaseSync(join(data, "messages.db"));
    const rows = db.prepare("SELECT id, json FROM messages ORDER BY id").all().map((row) => JSON.parse(String(row.json)));
    db.close();
    expect(rows[0].fileAttachments[0].path).toBe(join(data, "attachments", "note.txt"));
    expect(rows[1].text).toBe(`I wrote ${old}/workspaces/b1/report.md`);
    expect(readFileSync(`${old}/workspaces/b1/MEMORY.md`, "utf8")).toContain("report at");
    expect(JSON.parse(readFileSync(join(data, "moved-from.json"), "utf8"))).toEqual({ moves: [{ from: old, pathsRewritten: true }] });
    expect(rewriteLegacyDataDirPaths(data)).toEqual([]);
  });

  it("has its paths rebased when the desktop or a box's launcher moved it and left the link", () => {
    const root = home();
    const old = oldWorkspace(root);
    const data = join(root, ".fluffybot");
    renameSync(old, data);
    symlinkSync(".fluffybot", old);
    expect(rewriteLegacyDataDirPaths(data)).toContain("bots.json");
    expect(JSON.parse(readFileSync(join(data, "bots.json"), "utf8"))[0].cwd).toBe(join(data, "workspaces", "b1"));
  });

  it("gets its link back and its paths rebased when a start stopped between the move and the link", () => {
    const root = home();
    const old = oldWorkspace(root);
    const data = defaultDataDir(root);
    adoptLegacyDataDir(data);
    unlinkSync(old);
    expect(existsSync(old)).toBe(false);
    expect(rewriteLegacyDataDirPaths(data)).toContain("bots.json");
    expect(realpathSync(old)).toBe(data);
  });

  it("is never rebased for a data folder that was not moved", () => {
    const root = home();
    const old = oldWorkspace(root);
    expect(rewriteLegacyDataDirPaths(old)).toEqual([]);
    expect(JSON.parse(readFileSync(join(old, "bots.json"), "utf8"))[0].cwd).toBe(`${old}/workspaces/b1`);
  });
});
