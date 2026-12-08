import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { botBox, type WrappedSpawn } from "./bot-box/box.ts";
import type { BoxRequest } from "./bot-box/plan.ts";

import { hostTimeout } from "./testing/host-timeout.ts";
import {
  assertSafeCliArgv,
  boxedSpawn,
  cliVersionProbe,
  cliVersionReader,
  describeSpawnFailure,
  estimatedWindowsCommandLineChars,
  execCli,
  killCliTree,
  spawnCli,
  WINDOWS_SAFE_COMMAND_LINE_CHARS,
} from "./procs.ts";

describe("Windows CLI argument safety", () => {
  it("accepts ordinary launches", () => {
    const resolved = { command: "agy.exe", args: ["--model", "gemini-3.1-pro-high"] };
    expect(estimatedWindowsCommandLineChars(resolved)).toBeLessThan(WINDOWS_SAFE_COMMAND_LINE_CHARS);
    expect(() => assertSafeCliArgv(resolved, "win32")).not.toThrow();
  });

  it("rejects a prompt-sized argv before CreateProcess can fail opaquely", () => {
    const resolved = { command: "agy.exe", args: ["--print", "x".repeat(40_000)] };
    expect(() => assertSafeCliArgv(resolved, "win32")).toThrow(
      /pass large prompts through stdin or a file/,
    );
    try {
      assertSafeCliArgv(resolved, "win32");
    } catch (error) {
      expect((error as NodeJS.ErrnoException).code).toBe("ENAMETOOLONG");
    }
  });

  it("does not impose the Windows limit on other platforms", () => {
    const resolved = { command: "agy", args: ["--print", "x".repeat(40_000)] };
    expect(() => assertSafeCliArgv(resolved, "linux")).not.toThrow();
  });

  it("turns ENAMETOOLONG into an actionable message without echoing argv", () => {
    const error = Object.assign(new Error("private prompt contents"), { code: "ENAMETOOLONG" });
    const failure = describeSpawnFailure(error, "agy");
    expect(failure).toEqual({
      message: "`agy` received too much launch data for Windows; update this provider or pass its prompt through stdin/a file",
      setup: false,
    });
    expect(failure.message).not.toContain("private prompt contents");
  });
});

describe("spawn ENOENT", () => {
  const enoent = () => Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" });

  it("names a missing working folder instead of blaming the install (MOCA-309)", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "fluffybot-procs-")), "deleted-project");
    expect(describeSpawnFailure(enoent(), "/home/u/.fluffybot/tools/npm/bin/codex", missing)).toEqual({
      message: `This chat's working folder no longer exists: ${missing}. Choose another folder in the bot's settings, or create it again.`,
      setup: false,
    });
  });

  it("still reports a missing CLI when the working folder exists", () => {
    const failure = describeSpawnFailure(enoent(), "codex", tmpdir());
    expect(failure).toEqual({ message: "`codex` isn't installed, or isn't on this app's PATH", setup: true });
    expect(describeSpawnFailure(enoent(), "codex")).toEqual(failure);
  });

  it("really is what node reports for a missing cwd", async () => {
    const missing = join(mkdtempSync(join(tmpdir(), "fluffybot-procs-")), "gone");
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      spawn(process.execPath, ["--version"], { cwd: missing }).once("error", resolve);
    });
    expect(error.code).toBe("ENOENT");
    expect(describeSpawnFailure(error, process.execPath, missing).setup).toBe(false);
  });
});

describe("execCli timeout", () => {
  it.skipIf(process.platform === "win32")("calls back when the CLI traps SIGTERM and outlives its timeout", async () => {
    const started = Date.now();
    const err = await new Promise<Error | null>((resolve) => {
      execCli(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { timeout: hostTimeout(2_000) }, (error) => resolve(error));
    });
    // Without the escalation a child that trapped SIGTERM would hold this callback past the test's own timeout.
    expect(err).toMatchObject({ killed: true });
    expect(Date.now() - started).toBeLessThan(hostTimeout(15_000));
  }, hostTimeout(20_000));
});

describe("out of memory", () => {
  it.runIf(process.platform === "linux")("a bot's engine and its other work are the first the kernel stops, and anything else keeps its score", async () => {
    const forever = ["-e", "setInterval(() => {}, 1000)"];
    const engine = spawnCli(process.execPath, forever, { stdio: ["pipe", "pipe", "pipe"] }, "bot");
    const browser = spawnCli(process.execPath, forever, { stdio: ["pipe", "pipe", "pipe"], botWork: true });
    const other = spawnCli(process.execPath, forever, { stdio: ["pipe", "pipe", "pipe"] });
    try {
      expect(readFileSync(`/proc/${engine.pid}/oom_score_adj`, "utf8").trim()).toBe("1000");
      expect(readFileSync(`/proc/${browser.pid}/oom_score_adj`, "utf8").trim()).toBe("1000");
      expect(readFileSync(`/proc/${other.pid}/oom_score_adj`, "utf8").trim()).toBe(readFileSync("/proc/self/oom_score_adj", "utf8").trim());
    } finally {
      await Promise.all([killCliTree(engine), killCliTree(browser), killCliTree(other)]);
    }
  });
});

describe("CLI version probes", () => {
  it("keeps the last version through a timed-out probe and names the timeout without one", async () => {
    const timedOut = await new Promise<Error | null>((resolve) => {
      execCli(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeout: 200 }, (error) => resolve(error));
    });
    expect(cliVersionReader("claude")(timedOut, "")).toEqual({ probe: "slow", reason: expect.stringContaining("took longer than 8 seconds") });
    const read = cliVersionReader("claude");
    expect(read(null, " 2.1.302\n")).toEqual({ version: "2.1.302" });
    expect(read(timedOut, "")).toEqual({ version: "2.1.302" });
    const trapped = await new Promise<Error | null>((resolve) => {
      execCli(process.execPath, ["-e", "process.on('SIGTERM', () => process.exit(1)); setInterval(() => {}, 1000)"], { timeout: 200 }, (error) => resolve(error));
    });
    expect(read(trapped, "")).toEqual({ version: "2.1.302" });
    expect(read(Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }), "")).toEqual({ probe: "missing", reason: "`claude` CLI not found" });
  }, hostTimeout(20_000));

  // A stand-in CLI whose Nth run follows the Nth word of FAKE_PLAN: hang, late (answers after 400 ms), exit, kill, or answer.
  function plannedCli(plan: string): { cli: string; env: NodeJS.ProcessEnv; runs: () => number } {
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-version-probe-"));
    const cli = join(dir, "claude");
    const state = join(dir, "runs");
    writeFileSync(cli, `#!${process.execPath}
const fs = require("node:fs");
const runs = Number(fs.existsSync(process.env.FAKE_STATE) ? fs.readFileSync(process.env.FAKE_STATE, "utf8") : 0) + 1;
fs.writeFileSync(process.env.FAKE_STATE, String(runs));
const step = process.env.FAKE_PLAN.split(",")[runs - 1] || "answer";
const answer = () => process.stdout.write("2.1.302 (Claude Code)\\n");
if (step === "hang") setInterval(() => {}, 1000);
else if (step === "late") setTimeout(answer, 400);
else if (step === "exit") { process.stderr.write("Error: Cannot find module 'claude-native'\\n"); process.exit(3); }
else if (step === "kill") process.kill(process.pid, "SIGKILL");
else answer();
`);
    chmodSync(cli, 0o755);
    return { cli, env: { ...process.env, FAKE_PLAN: plan, FAKE_STATE: state }, runs: () => Number(readFileSync(state, "utf8")) };
  }

  it.skipIf(process.platform === "win32")("reads a CLI that timed out once again before reporting, and never calls a slow CLI missing", async () => {
    const once = plannedCli("hang,answer");
    expect(await cliVersionProbe(once.cli, { coldMs: 300, warmMs: 300 })(once.env)).toEqual({ version: "2.1.302 (Claude Code)" });
    expect(once.runs()).toBe(2);
    const twice = plannedCli("hang,hang");
    const slow = await cliVersionProbe(twice.cli, { coldMs: 300, warmMs: 300 })(twice.env);
    expect(slow).toEqual({ probe: "slow", reason: expect.stringContaining("took longer than") });
    expect(JSON.stringify(slow)).not.toMatch(/not found|install/i);
    expect(twice.runs()).toBe(2);
  }, hostTimeout(20_000));

  it.skipIf(process.platform === "win32")("gives the first read, on a cold disk, the longer timeout and later reads the short one", async () => {
    const late = plannedCli("late,late,late");
    const read = cliVersionProbe(late.cli, { coldMs: 5_000, warmMs: 100 });
    expect(await read(late.env)).toEqual({ version: "2.1.302 (Claude Code)" });
    // Warm, a late answer is a timeout, and the CLI that answered before keeps its version.
    expect(await read(late.env)).toEqual({ version: "2.1.302 (Claude Code)" });
    expect(late.runs()).toBe(2);
  }, hostTimeout(20_000));

  it.skipIf(process.platform === "win32")("says a CLI that exits with an error or is killed failed, after one more try", async () => {
    const exits = plannedCli("exit,exit");
    expect(await cliVersionProbe(exits.cli, { coldMs: 5_000 })(exits.env)).toEqual({ probe: "failed", reason: expect.stringMatching(/exited with code 3.*Cannot find module 'claude-native'/s) });
    expect(exits.runs()).toBe(2);
    const killed = plannedCli("kill,kill");
    expect(await cliVersionProbe(killed.cli, { coldMs: 5_000 })(killed.env)).toEqual({ probe: "failed", reason: expect.stringContaining("SIGKILL") });
    const recovers = plannedCli("kill,answer");
    expect(await cliVersionProbe(recovers.cli, { coldMs: 5_000 })(recovers.env)).toEqual({ version: "2.1.302 (Claude Code)" });
  }, hostTimeout(20_000));

  it.skipIf(process.platform === "win32")("says a CLI that is not there, or a link whose package is gone, is missing, without a second try", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-version-probe-"));
    expect(await cliVersionProbe(join(dir, "claude"))({ ...process.env })).toEqual({ probe: "missing", reason: expect.stringContaining("CLI not found") });
    symlinkSync("../lib/node_modules/@anthropic-ai/claude-code/cli.js", join(dir, "dangling"));
    expect(await cliVersionProbe(join(dir, "dangling"))({ ...process.env })).toEqual({ probe: "missing", reason: expect.stringContaining("CLI not found") });
  }, hostTimeout(20_000));
});

describe("a bot's other work where bots run as their own user", () => {
  afterEach(() => vi.restoreAllMocks());
  const asked: BoxRequest[] = [];
  const box = (runsBotWork: boolean) => {
    asked.length = 0;
    vi.spyOn(botBox, "runsBotWork").mockReturnValue(runsBotWork);
    vi.spyOn(botBox, "wrap").mockImplementation((request) => { asked.push(request); return { command: "client" } as WrappedSpawn; });
  };
  const resolved = { command: "/usr/local/bin/claude", args: ["-p"] };

  it("runs a background call or keep-warm ping as that user, keeping the names its caller set", () => {
    box(true);
    const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-x", NANO_GPT_API_KEY: "nano" };
    expect(boxedSpawn(resolved, { cwd: "/tmp/fluffybot-claude-background-x", env, botWork: true }, "fluffybot")?.command).toBe("client");
    expect(asked[0]).toMatchObject({ command: "/usr/local/bin/claude", cwd: "/tmp/fluffybot-claude-background-x" });
    expect([...asked[0]!.allowEnv!].sort()).toEqual(["ANTHROPIC_API_KEY", "NANO_GPT_API_KEY"]);
  });

  it("leaves it alone elsewhere, and so the server's own spawns and one kept out on purpose", () => {
    box(false);
    expect(boxedSpawn(resolved, { botWork: true }, "fluffybot")).toBeNull();
    box(true);
    expect(boxedSpawn(resolved, {}, "fluffybot")).toBeNull();
    expect(boxedSpawn(resolved, { botWork: true, box: false }, "fluffybot")).toBeNull();
    expect(asked).toEqual([]);
  });
});
