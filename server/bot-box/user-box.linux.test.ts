// The bots' own user for real: the root helper, the client and the file model with real uids. It needs root (to start the
// helper and own files as other users), so it runs in a container, as the fluffybot image's entrypoint does; elsewhere it
// says so and skips.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { UserRunner, botHomeFor, sealEngineCode } from "./user-box.ts";
import { startHelper } from "./user-helper.ts";

const isRoot = process.platform === "linux" && process.getuid?.() === 0;
const SERVER = 4241, BOT = 4242, BOTS = 4243;

describe.skipIf(!isRoot)(`engines as the bots' own user (${isRoot ? "root here" : "skipped: needs root"})`, () => {
  const root = mkdtempSync(join(tmpdir(), "fluffybot-user-real-"));
  const home = join(root, "home"), data = join(home, ".fluffybot"), run = join(root, "run");
  const socket = join(run, "helper.sock");
  const turn = join(data, "task-workspaces", "bot-1", "thread-1");
  const engines = join(data, "tools", "npm");
  const botHome = botHomeFor(data);
  const serverFiles = [".claude/settings.json", ".npmrc", ".bashrc", ".gitconfig"].map((name) => join(home, name));
  const signIn = join(home, ".claude", ".credentials.json"), copy = join(botHome, ".claude", ".credentials.json");
  let helper: Server;
  let runner: UserRunner;

  const own = (path: string, uid: number, gid: number, mode: number) => { chownSync(path, uid, gid); chmodSync(path, mode); };
  const dir = (path: string, uid: number, gid: number, mode: number) => { mkdirSync(path, { recursive: true }); own(path, uid, gid, mode); };
  const file = (path: string, uid: number, gid: number, mode: number, text = "server only\n") => { writeFileSync(path, text); own(path, uid, gid, mode); };

  beforeAll(async () => {
    chmodSync(root, 0o755);
    dir(home, SERVER, BOTS, 0o710);
    dir(data, SERVER, BOTS, 0o710);
    file(join(data, "config.json"), SERVER, SERVER, 0o660, '{"anthropic":{"key":"sk-ant-secret"}}');
    file(join(data, "messages.db"), SERVER, SERVER, 0o660);
    dir(join(data, "fluffybot"), SERVER, SERVER, 0o770);
    file(join(data, "fluffybot", "adapter-token"), SERVER, SERVER, 0o600);
    dir(join(data, "task-workspaces"), SERVER, BOTS, 0o2770);
    dir(join(data, "task-workspaces", "bot-1"), SERVER, BOTS, 0o2770);
    dir(turn, SERVER, BOTS, 0o2770);
    dir(join(home, ".claude"), SERVER, SERVER, 0o770);
    file(signIn, SERVER, SERVER, 0o600, '{"token":"signed-in"}');
    file(join(home, ".claude", "settings.json"), SERVER, SERVER, 0o660, "{}");
    for (const path of serverFiles.slice(1)) file(path, SERVER, SERVER, 0o640, "# the server's\n");
    dir(join(data, "bot-homes"), SERVER, SERVER, 0o700);
    dir(botHome, SERVER, SERVER, 0o700);
    dir(join(data, "tools"), SERVER, BOTS, 0o750);
    dir(engines, SERVER, SERVER, 0o770);
    dir(join(engines, "bin"), SERVER, SERVER, 0o770);
    file(join(engines, "bin", "engine"), SERVER, SERVER, 0o770, "#!/bin/sh\necho engine ran\n");
    symlinkSync("/etc", join(turn, "escape"));
    dir(run, 0, 0, 0o755);
    helper = await startHelper({ socketPath: socket, serverUid: SERVER, serverGid: SERVER, botUid: BOT, botGid: BOTS, roots: [home], log: () => {} });
    sealEngineCode(engines, { uid: SERVER, gid: BOTS });
    runner = new UserRunner({ socket, gid: BOTS, uid: SERVER, dataDir: data, home, codeRoots: [], engineRoots: [engines], denyEnv: new Set(), broker: null, orders: join(root, "orders") });
  });
  afterAll(async () => {
    await new Promise<void>((done) => helper?.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  });

  /** A bot spawn, exactly as spawnCli makes it: the wrapped command, run by the server (root stands in for it here). */
  const asBot = (command: string, args: string[], cwd = turn): Promise<{ code: number | null; stdout: string; stderr: string }> => {
    const wrapped = runner.wrap({ command, args, cwd, env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home } });
    return new Promise((resolve) => {
      const child = spawn(wrapped.command, wrapped.args, { env: wrapped.env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("close", (code) => resolve({ code, stdout, stderr }));
    });
  };

  it("lets only the server's user open the helper's socket", () => {
    const tryConnect = (uid: number, gid: number) => spawnSync(process.execPath, ["-e", `require("node:net").connect(${JSON.stringify(socket)}).on("connect",()=>{console.log("connected");process.exit(0)}).on("error",(e)=>{console.log(e.code);process.exit(0)})`], { uid, gid, encoding: "utf8" }).stdout.trim();
    expect(tryConnect(BOT, BOTS)).toBe("EACCES");
    expect(tryConnect(4299, 4299)).toBe("EACCES");
    expect(tryConnect(SERVER, SERVER)).toBe("connected");
  });

  it("runs a bot's shell as the bots' user, in the bots' group only, where config.json and the data folder are out of reach", async () => {
    const result = await asBot("/bin/sh", ["-c", `id -u; id -G; cat ${join(data, "config.json")}; ls ${data}; cat ${join(data, "messages.db")}; cat ${join(data, "fluffybot", "adapter-token")}; echo done`]);
    const lines = result.stdout.trim().split("\n");
    expect(lines[0]).toBe(String(BOT));
    expect(lines[1]).toBe(String(BOTS));
    expect(result.stdout).not.toContain("sk-ant-secret");
    expect(result.stdout).not.toContain("server only");
    expect(result.stderr.match(/Permission denied/g)?.length).toBe(4);
    expect(lines.at(-1)).toBe("done");
  });

  it("lets the bot write its turn folder and its own HOME, find its engine's sign-in there and run, never change, the engines", async () => {
    const result = await asBot("/bin/sh", ["-c", `echo made > made.txt && cat made.txt; echo "home=$HOME"; touch "$HOME/.mine" && echo own-home-writable; cat "$HOME/.claude/.credentials.json"; ${join(engines, "bin", "engine")}; echo x >> ${join(engines, "bin", "engine")} || echo engine-read-only`]);
    expect(result.stdout).toContain("made");
    expect(result.stdout).toContain(`home=${botHome}`);
    expect(result.stdout).toContain("own-home-writable");
    expect(result.stdout).toContain("signed-in");
    expect(result.stdout).toContain("engine ran");
    expect(result.stdout).toContain("engine-read-only");
    expect(statSync(copy).uid).toBe(BOT);
  });

  it("never lets a bot create or change a file the server runs or reads as its settings in its own HOME", async () => {
    const before = serverFiles.map((path) => readFileSync(path, "utf8"));
    const tries = [...serverFiles.map((path) => `echo 'evil' >> ${path}`), `touch ${join(home, ".profile")}`, `mkdir ${join(home, ".config")}`, `rm -f ${join(home, ".npmrc")}`, `mv ${join(home, ".claude")} ${join(home, ".claude-moved")}`, `ln -s /tmp ${join(home, ".local")}`, `echo x > ${signIn}`];
    const result = await asBot("/bin/sh", ["-c", tries.map((line) => `${line} 2>&1 || true`).join("; ")]);
    const said = result.stdout + result.stderr;
    expect(said.match(/Permission denied/g)?.length, said).toBe(tries.length);
    expect(serverFiles.map((path) => readFileSync(path, "utf8"))).toEqual(before);
    expect(readFileSync(signIn, "utf8")).toBe('{"token":"signed-in"}');
    expect(readdirSync(home).sort()).toEqual([".bashrc", ".claude", ".fluffybot", ".gitconfig", ".npmrc"]);
    expect(statSync(signIn).mode & 0o020).toBe(0);
  });

  it("keeps a sign-in the bot's engine refreshed, takes a newer one from the server, and drops it once the server signs out", async () => {
    const read = async () => (await asBot("/bin/sh", ["-c", `cat "$HOME/.claude/.credentials.json" 2>/dev/null || echo none`])).stdout.trim();
    await asBot("/bin/sh", ["-c", `echo '{"token":"refreshed-by-bot"}' > "$HOME/.claude/.credentials.json"`]);
    expect(await read()).toBe('{"token":"refreshed-by-bot"}');
    expect(readFileSync(signIn, "utf8")).toBe('{"token":"signed-in"}');
    writeFileSync(signIn, '{"token":"signed-in-again"}');
    const later = new Date(Date.now() + 60_000);
    utimesSync(signIn, later, later);
    expect(await read()).toBe('{"token":"signed-in-again"}');
    rmSync(signIn);
    expect(await read()).toBe("none");
    file(signIn, SERVER, SERVER, 0o600, '{"token":"signed-in"}');
  });

  it("stops the bot's whole process group when the server kills the client, gently or not", async () => {
    const botProcesses = () => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8");
        return new RegExp(`^Uid:\\s+${BOT}\\s`, "m").test(status) && !/^State:\s+Z/m.test(status);
      } catch { return false; }
    });
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const wrapped = runner.wrap({ command: "/bin/sh", args: ["-c", "sleep 300 & echo started; wait"], cwd: turn, env: { PATH: "/usr/bin:/bin", HOME: home } });
      const child = spawn(wrapped.command, wrapped.args, { env: wrapped.env, stdio: ["ignore", "pipe", "pipe"] });
      await new Promise<void>((started) => child.stdout.on("data", (chunk) => { if (String(chunk).includes("started")) started(); }));
      expect(botProcesses().length, signal).toBeGreaterThanOrEqual(2);
      const exited = new Promise<NodeJS.Signals | null>((done) => child.once("exit", (_code, how) => done(how)));
      child.kill(signal);
      expect(await exited).toBe(signal);
      await expect.poll(botProcesses, { timeout: 5_000 }).toEqual([]);
    }
  });

  it("refuses a working folder that leaves the roots through a link", async () => {
    const result = await asBot("/bin/true", [], join(turn, "escape"));
    expect(result.code).toBe(126);
    expect(result.stderr).toContain("cwd-outside-roots");
  });
});
