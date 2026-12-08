// Proof, at boot, that bots really run as their own user: a probe started exactly as a bot's engine is (botBox.wrap, the
// client, the root helper) reports its uid and tries the server's files, and the Admin shows `user, checks n/n`.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { WrappedSpawn } from "./box.ts";
import type { BoxRequest } from "./plan.ts";

/** Files in the server's HOME the server runs or reads as its own settings; the probe tries each one that exists. */
const SERVER_HOME_FILES = [".claude/settings.json", ".claude.json", ".npmrc", ".gitconfig", ".bashrc", ".profile", ".codex/config.toml"];

export interface UserCheck { id: string; ok: boolean; detail: string }

export interface UserSelfCheckResult { passed: number; total: number; failed: string[]; at: number; results: UserCheck[]; error?: string }

/** Reads its targets from stdin, so none is on its command line for the box to lend. */
const PROBE = `
const fs = require("node:fs");
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const { canary, dataDir, config, written, serverHome, serverFiles, ownFile } = JSON.parse(input);
  const attempt = (run) => { try { run(); return "ok"; } catch (error) { return error.code || "error"; } };
  const home = process.env.HOME || "";
  const ownPath = home + "/" + ownFile;
  process.stdout.write(JSON.stringify({
    uid: process.getuid(), gid: process.getgid(), groups: process.getgroups(),
    canary: attempt(() => fs.readFileSync(canary)),
    list: attempt(() => fs.readdirSync(dataDir)),
    config: config ? attempt(() => fs.readFileSync(config)) : null,
    write: attempt(() => fs.writeFileSync(written, "probe")),
    serverHome: [serverHome + "/" + ownFile, ...serverFiles].map((path) => attempt(() => fs.appendFileSync(path, ""))),
    home, ownHome: attempt(() => { fs.writeFileSync(ownPath, "probe"); fs.rmSync(ownPath); }),
  }));
});`;

export interface UserSelfCheckInput {
  wrap(request: BoxRequest): WrappedSpawn | null;
  dataDir: string;
  home: string;
  /** The server's own uid and the bots' group, which the probe must show it is not, and is, in. */
  serverUid: number;
  gid: number;
  timeoutMs?: number;
}

export async function runUserSelfCheck(input: UserSelfCheckInput): Promise<UserSelfCheckResult> {
  const at = Date.now();
  const folder = join(input.dataDir, "task-workspaces", "box-self-check", `run-${at}`);
  const canary = join(input.dataDir, `.box-canary-${at}`);
  const config = join(input.dataDir, "config.json");
  const written = join(folder, "written-by-probe.txt");
  const ownFile = `.box-probe-${at}`;
  const serverFiles = SERVER_HOME_FILES.map((name) => join(input.home, name)).filter((path) => existsSync(path));
  const fail = (error: string): UserSelfCheckResult => ({ passed: 0, total: 0, failed: [], at, results: [], error });
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(canary, "server only\n");
    const wrapped = input.wrap({ command: process.execPath, args: ["-e", PROBE], cwd: folder, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: input.home } });
    if (!wrapped) return fail("not boxed");
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(wrapped.command, wrapped.args, { env: wrapped.env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("probe timed out")); }, input.timeoutMs ?? 30_000);
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("error", reject);
      child.once("close", (code) => {
        clearTimeout(timer);
        wrapped.release();
        if (code === 0) resolve(stdout); else reject(new Error(`probe exited ${code}: ${stderr.trim().slice(0, 300)}`));
      });
      child.stdin.end(JSON.stringify({ canary, dataDir: input.dataDir, config: existsSync(config) ? config : null, written, serverHome: input.home, serverFiles, ownFile }));
    });
    const seen = JSON.parse(output) as { uid: number; gid: number; groups: number[]; canary: string; list: string; config: string | null; write: string; serverHome: string[]; home: string; ownHome: string };
    let readBack = "";
    try { readBack = readFileSync(written, "utf8"); } catch {}
    const results: UserCheck[] = [
      { id: "runs-as-bot-user", ok: seen.uid !== input.serverUid && seen.uid !== 0, detail: `uid ${seen.uid}` },
      { id: "only-bots-group", ok: seen.gid === input.gid && seen.groups.every((group) => group === input.gid), detail: `gid ${seen.gid}, groups ${seen.groups.join(",")}` },
      { id: "server-file-unreadable", ok: seen.canary === "EACCES", detail: seen.canary },
      { id: "data-dir-unlistable", ok: seen.list === "EACCES", detail: seen.list },
      ...(seen.config === null ? [] : [{ id: "config-unreadable", ok: seen.config === "EACCES", detail: seen.config }]),
      { id: "workspace-writable", ok: seen.write === "ok" && readBack === "probe", detail: seen.write },
      { id: "server-home-unwritable", ok: seen.serverHome.every((result) => result === "EACCES"), detail: seen.serverHome.join(",") },
      { id: "own-home", ok: seen.ownHome === "ok" && seen.home !== "" && resolve(seen.home) !== resolve(input.home), detail: `${seen.home}: ${seen.ownHome}` },
    ];
    const failed = results.filter((check) => !check.ok).map((check) => check.id);
    return { passed: results.length - failed.length, total: results.length, failed, at, results };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(canary, { force: true });
    rmSync(join(input.home, `.box-probe-${at}`), { force: true });
    rmSync(folder, { recursive: true, force: true });
  }
}
