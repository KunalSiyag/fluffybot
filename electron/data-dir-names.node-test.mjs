import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { acquireDataDirLease } from "./data-dir-lease.mjs";
import { currentDataDirFor, defaultDataDir, legacyDataDirsFor } from "./data-dir-names.mjs";
import { createEnvironmentsFile } from "./environments-file.mjs";

const home = path.resolve("/home/me");
const inHome = (name) => path.join(home, name);
const elsewhere = (...names) => path.resolve("/mnt/disk", ...names);

test("the default data folder and a named environment's were kept under the earlier names", () => {
  assert.equal(defaultDataDir(home), inHome(".fluffybot"));
  assert.deepEqual(legacyDataDirsFor(inHome(".fluffybot"), home), [inHome(".openmausbot"), inHome(".opengrokbot")]);
  assert.deepEqual(legacyDataDirsFor(inHome(".fluffybot-work"), home), [inHome(".openmausbot-work"), inHome(".opengrokbot-work")]);
});

test("a folder chosen anywhere else, or one that is not a data folder, has no earlier name", () => {
  for (const dir of [elsewhere(".fluffybot"), path.join(home, "projects", ".fluffybot"), inHome("Documents"), inHome(".fluffybotish")]) {
    assert.deepEqual(legacyDataDirsFor(dir, home), [], dir);
  }
  assert.deepEqual(legacyDataDirsFor(inHome(".fluffybot-companion"), home), [inHome(".opengrokbot-companion")],
    "the companion's own folder is never taken for an environment's");
});

test("a saved path under an earlier name is given the current one; any other path stays", () => {
  assert.equal(currentDataDirFor(inHome(".openmausbot"), home), inHome(".fluffybot"));
  assert.equal(currentDataDirFor(inHome(".openmausbot-work"), home), inHome(".fluffybot-work"));
  assert.equal(currentDataDirFor(inHome(".opengrokbot"), home), inHome(".fluffybot"));
  for (const dir of [inHome(".fluffybot-work"), elsewhere(".openmausbot-work"), inHome(".openmausbot-companion"), inHome("Work")]) {
    assert.equal(currentDataDirFor(dir, home), dir, dir);
  }
});

test("environments.json: a local environment in ~/.openmausbot-<slug> is saved again under ~/.fluffybot-<slug>, and its folder moves with its lease", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fluffybot-environments-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "userData", "environments.json");
  fs.mkdirSync(path.dirname(file));
  const oldWork = path.join(root, ".openmausbot-work");
  fs.mkdirSync(oldWork);
  fs.writeFileSync(path.join(oldWork, "config.json"), "{}");
  fs.writeFileSync(file, JSON.stringify({
    version: 2,
    activeId: "work",
    environments: [
      { id: "work", kind: "local", name: "Work", dataDir: oldWork },
      { id: "disk", kind: "local", name: "Disk", dataDir: path.join(root, "disk") },
      { id: "box", kind: "remote", name: "Box", origin: "https://box.example" },
    ],
  }));
  const store = createEnvironmentsFile({ file: () => file, fs, path,
    currentDataDir: (dir) => currentDataDirFor(dir, root), legacyDataDirs: (dir) => legacyDataDirsFor(dir, root) });

  const state = store.read();
  const work = state.environments.find((entry) => entry.id === "work");
  assert.equal(work.dataDir, path.join(root, ".fluffybot-work"));
  assert.equal(work.missing, false, "still in its old folder until the lease moves it, so not missing");
  assert.equal(state.environments.find((entry) => entry.id === "disk").dataDir, path.join(root, "disk"));
  assert.equal(state.environments.find((entry) => entry.id === "disk").missing, true);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.environments.find((entry) => entry.id === "work").dataDir, path.join(root, ".fluffybot-work"), "written back");
  assert.equal(saved.environments.find((entry) => entry.id === "box").origin, "https://box.example");

  const lease = acquireDataDirLease(work.dataDir, { legacyDataDirs: legacyDataDirsFor(work.dataDir, root) });
  lease.release();
  assert.equal(fs.readFileSync(path.join(root, ".fluffybot-work", "config.json"), "utf8"), "{}");
  assert.equal(fs.readlinkSync(oldWork), process.platform === "win32" ? path.join(root, ".fluffybot-work") : ".fluffybot-work");
  assert.equal(store.read().environments.find((entry) => entry.id === "work").missing, false);
});

test("main: every data-folder lease moves the folder's earlier name first, and nothing makes the new folder before it", () => {
  const main = fs.readFileSync(new URL("./main.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(main.split("\n").find((line) => line.startsWith("import ")), 'import { carriedKeyStoreName } from "./desktop-identity.mjs";',
    "old setting names and the settings folder are taken over before any other module reads them");
  assert.match(main, /function acquireDataDirLeaseFor\(dir\) \{\n(?:.*\n)?  return acquireDataDirLease\(dir, \{ legacyDataDirs: legacyDataDirsFor\(dir, app\.getPath\("home"\)\) \}\);/);
  assert.equal(main.match(/acquireDataDirLease\(/g).length, 1, "no lease is taken without the earlier names");
  assert.match(main, /createDir: async \(dir\) => \{\n(?:.*\n)?          if \(legacyDataDirsFor\(dir, app\.getPath\("home"\)\)\.some\(\(legacy\) => fs\.existsSync\(legacy\)\)\) return;/);
  assert.match(main, /currentDataDir: dir => currentDataDirFor\(dir, app\.getPath\("home"\)\), legacyDataDirs: dir => legacyDataDirsFor\(dir, app\.getPath\("home"\)\)/);
  assert.match(main, /return process\.env\.FLUFFYBOT_DATA_DIR \|\| defaultDataDir\(app\.getPath\("home"\)\);/);
});
