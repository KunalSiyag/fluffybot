import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClaudeDriver } from "./drivers/claude.ts";
import { enginesBinDir, registerEnginesBinDir } from "./engine-install.ts";
import { brokenNpmEngines, repairNpmEngines } from "./engine-repair.ts";
import { findCliCandidates, resetPathCacheForTests } from "./env-path.ts";
import { packHome, unpackHome } from "./fluffybot-home-backup.ts";
import { ProviderRegistry } from "./harness/registry.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const FAKE_CLAUDE = join(dirname(fileURLToPath(import.meta.url)), "testing", "fake-claude-cli.ts");
const CLAUDE_PACKAGE = "@anthropic-ai/claude-code";
const KEY = "gmi-test-key-0123456789";

const CLAUDE_CLI = `#!${process.execPath}\nawait import(${JSON.stringify(pathToFileURL(FAKE_CLAUDE).href)});\n`;

/** What `npm install -g --prefix <prefix> @anthropic-ai/claude-code` leaves: the package, and bin/claude linking into it. */
const INSTALL_CLAUDE = `(prefix, cli) => {
  const { mkdirSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
  const { join } = require("node:path");
  const pkg = join(prefix, "lib", "node_modules", "@anthropic-ai", "claude-code");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "cli.mjs"), cli, { mode: 0o755 });
  mkdirSync(join(prefix, "bin"), { recursive: true });
  rmSync(join(prefix, "bin", "claude"), { force: true });
  symlinkSync("../lib/node_modules/@anthropic-ai/claude-code/cli.mjs", join(prefix, "bin", "claude"));
}`;

/** A stand-in npm: logs its arguments and installs Claude into the prefix it is given, as npm would. */
function fakeNpm(dir: string, log: string): string {
  mkdirSync(dir, { recursive: true });
  const npm = join(dir, "npm");
  writeFileSync(npm, `#!${process.execPath}
const args = process.argv.slice(2);
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
(${INSTALL_CLAUDE})(args[args.indexOf("--prefix") + 1], ${JSON.stringify(CLAUDE_CLI)});
`, { mode: 0o755 });
  chmodSync(npm, 0o755);
  return npm;
}

describe.skipIf(process.platform === "win32")("repairing engines a restored home lost", () => {
  let scratch: string;
  let originalPath: string | undefined;
  const lines: string[] = [];

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "fluffybot-engine-repair-"));
    originalPath = process.env.PATH;
    lines.length = 0;
    resetPathCacheForTests();
  });

  function installClaude(prefix: string): void {
    const npm = fakeNpm(join(scratch, "setup-npm"), join(scratch, "setup-npm.jsonl"));
    const run = spawnSync(npm, ["install", "-g", "--prefix", prefix, `${CLAUDE_PACKAGE}@latest`], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
  }

  afterEach(() => {
    process.env.PATH = originalPath;
    resetPathCacheForTests();
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A box's home (/data) with Claude installed from Settings and signed in, backed up, then restored on a fresh box. */
  async function restoredBox(): Promise<{ box: string; data: string }> {
    const home = join(scratch, "home");
    installClaude(join(home, ".fluffybot", "tools", "npm"));
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "fake-auth.json"), JSON.stringify({ email: "owner@example.com" }));
    const work = join(scratch, "work");
    mkdirSync(work);
    await packHome(home, KEY, join(work, "home.bin"), work);
    const box = join(scratch, "box");
    mkdirSync(box);
    await unpackHome(join(work, "home.bin"), box, KEY);
    return { box, data: join(box, ".fluffybot") };
  }

  it("brings Claude back after a restore that kept its login but dropped node_modules", async () => {
    const { box, data } = await restoredBox();
    const claude = join(enginesBinDir(data), "claude");
    // What the restore leaves: the login, and a command linking to a package that is not there.
    expect(existsSync(join(box, ".claude", "fake-auth.json"))).toBe(true);
    expect(lstatSync(claude).isSymbolicLink()).toBe(true);
    expect(existsSync(claude)).toBe(false);

    const npmDir = join(scratch, "npm-path");
    fakeNpm(npmDir, join(scratch, "npm-calls.jsonl"));
    process.env.PATH = npmDir;
    registerEnginesBinDir(data, []);
    const registry = new ProviderRegistry([ClaudeDriver], { enginesBaseDir: data, log: (line) => lines.push(line) });
    await registry.load({ claude: { driver: "claudeAgent", environment: { CLAUDE_CONFIG_DIR: join(box, ".claude"), FAKE_CLAUDE_AUTH: "file" } } });
    try {
      expect((await registry.describe())[0].snapshot).toMatchObject({ state: "unavailable", probe: "missing" });

      expect(await registry.repairNpmEngines()).toEqual([CLAUDE_PACKAGE]);
      expect(existsSync(claude)).toBe(true);
      const calls = readFileSync(join(scratch, "npm-calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
      expect(calls).toEqual([expect.arrayContaining(["install", "-g", "--prefix", join(data, "tools", "npm"), `${CLAUDE_PACKAGE}@latest`])]);
      expect((await registry.describe())[0].snapshot).toMatchObject({ state: "available", authenticated: true, account: { email: "owner@example.com" } });
      expect(lines).toEqual(expect.arrayContaining([
        `engine repair: claude (${CLAUDE_PACKAGE}) links to a package that is gone; reinstalling it`,
        `engine repair: reinstalled ${CLAUDE_PACKAGE}`,
        expect.stringMatching(/^engine availability: claude \(claudeAgent\) unavailable\/missing -> available: /),
      ]));

      // The copy the image bakes in is a fallback: the app's own install still comes first on PATH.
      const baked = join(scratch, "opt", "bin");
      mkdirSync(baked, { recursive: true });
      writeFileSync(join(baked, "claude"), "#!/bin/sh\necho baked\n", { mode: 0o755 });
      process.env.PATH = `${npmDir}:${baked}`;
      resetPathCacheForTests();
      registerEnginesBinDir(data, []);
      expect(findCliCandidates("claude")).toEqual([claude, join(baked, "claude")]);
    } finally {
      await registry.disposeAll();
    }
  }, hostTimeout(60_000));

  it("finds only engine commands whose package is gone, and leaves healthy, foreign and absent ones alone", () => {
    const prefix = join(scratch, "data", "tools", "npm");
    installClaude(prefix);
    const engines = [{ pkg: CLAUDE_PACKAGE, cli: "claude" }, { pkg: "@openai/codex", cli: "codex" }];
    expect(brokenNpmEngines(engines, join(scratch, "data"))).toEqual([]);
    // Codex never installed here; a person's own link names no engine.
    symlinkSync("/nowhere/at/all", join(prefix, "bin", "something-else"));
    rmSync(join(prefix, "lib", "node_modules"), { recursive: true, force: true });
    expect(brokenNpmEngines(engines, join(scratch, "data"))).toEqual([{ pkg: CLAUDE_PACKAGE, cli: "claude" }]);
  });

  it("logs a reinstall that fails and goes on with the next engine", async () => {
    const data = join(scratch, "data");
    const prefix = join(data, "tools", "npm");
    mkdirSync(join(prefix, "bin"), { recursive: true });
    symlinkSync("../lib/node_modules/@anthropic-ai/claude-code/cli.mjs", join(prefix, "bin", "claude"));
    symlinkSync("../lib/node_modules/@openai/codex/bin/codex.js", join(prefix, "bin", "codex"));
    const tried: string[] = [];
    const repaired = await repairNpmEngines([{ pkg: CLAUDE_PACKAGE, cli: "claude" }, { pkg: "@openai/codex", cli: "codex" }], {
      baseDir: data,
      log: (line) => lines.push(line),
      install: async (pkg) => {
        tried.push(pkg);
        if (pkg === CLAUDE_PACKAGE) throw new Error("npm could not install @anthropic-ai/claude-code on this server.");
        appendFileSync(join(scratch, "installed"), pkg);
      },
    });
    expect(tried).toEqual([CLAUDE_PACKAGE, "@openai/codex"]);
    expect(repaired).toEqual(["@openai/codex"]);
    expect(lines).toEqual([
      `engine repair: claude (${CLAUDE_PACKAGE}) links to a package that is gone; reinstalling it`,
      `engine repair: could not reinstall ${CLAUDE_PACKAGE}: npm could not install @anthropic-ai/claude-code on this server.`,
      "engine repair: codex (@openai/codex) links to a package that is gone; reinstalling it",
      "engine repair: reinstalled @openai/codex",
    ]);
  });
});
