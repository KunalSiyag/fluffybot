import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { BOX_ORDER_ENV, type ClientOrder } from "./user-client.ts";
import { planBox } from "./plan.ts";
import { botHomeFor, grantToBots, lendable, lentPaths, sealEngineCode, SIGN_IN_COPY, UserRunner, USER_CLIENT_SCRIPT, withSignIns } from "./user-box.ts";

const root = mkdtempSync(join(tmpdir(), "fluffybot-user-box-"));
const home = join(root, "home");
const data = join(home, ".fluffybot");
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("what may ever be lent to the bots' group", () => {
  it("inside the data folder, only turn folders, a bot's SOUL.md and permission sockets", () => {
    for (const path of ["workspaces/bot-1", "workspaces/bot-1/notes.md", "task-workspaces/bot-1/thread-1", "tmp/fluffybot-mcp-x/mcp.json", "hook-tokens/abc/token", "bots/bot-1/SOUL.md", "perm-ab12cd34.sock"]) {
      expect(lendable(join(data, path), data), path).toBe(true);
    }
    for (const path of ["config.json", "messages.db", "sessions.json", "runtime.db", "fluffybot/adapter-token", "fluffybot/gmi-key", "providers/x/auth.json", "box/broker.sock", "box/orders/x.json", "bots/bot-1/settings.json", "bots/bot-1", "workspaces", "task-workspaces", "perm-x.sock.bak", "mcp-oauth.json", "engine-homes/team", "engine-homes/team/.codex/config.toml", "bot-homes/own"]) {
      expect(lendable(join(data, path), data), path).toBe(false);
    }
    expect(lendable(data, data)).toBe(false);
    expect(lendable(home, data)).toBe(false);
    expect(lendable("/", data)).toBe(false);
    expect(lendable("/tmp/fluffybot-mcp-x/mcp.json", data)).toBe(true);
  });

  it("never lends a command line's path into the server's state, as the bubblewrap plan would bind it read-only", () => {
    const setup = { dataDir: data, home, codeRoots: ["/app"], engineRoots: [join(data, "tools", "npm")] };
    const plan = planBox({ ...setup, bridges: [] }, {
      command: "claude", args: ["--mcp-config", "/tmp/fluffybot-mcp-x/mcp.json", join(data, "config.json"), `--settings=${join(data, "fluffybot", "gmi-key")}`],
      cwd: join(data, "task-workspaces", "bot-1", "thread-1"), env: {}, rw: [join(data, "perm-ab12cd34.sock"), join(data, "messages.db")], net: "shared",
    });
    expect(lentPaths(plan, setup)).toEqual([
      { path: join(data, "task-workspaces", "bot-1", "thread-1"), access: "rw" },
      { path: join(data, "workspaces", "bot-1"), access: "rw" },
      { path: join(data, "perm-ab12cd34.sock"), access: "rw" },
      { path: "/tmp/fluffybot-mcp-x/mcp.json", access: "ro" },
      { path: join(data, "bots", "bot-1", "SOUL.md"), access: "ro" },
    ]);
  });

  it("never lends anything of the server's HOME writable, whatever the plan or a setting names; read-only at most", () => {
    const setup = { dataDir: data, home, codeRoots: ["/app"], engineRoots: [] };
    const botHome = botHomeFor(data);
    const plan = planBox({ ...setup, home: botHome, bridges: [] }, {
      command: "gemini", args: [join(home, ".config", "tool.json")], cwd: join(data, "task-workspaces", "bot-1", "thread-1"),
      env: { GEMINI_HOME: join(home, ".gemini"), XDG_CACHE_HOME: join(home, ".cache") }, rw: [join(home, ".npmrc"), join(home, ".claude"), "/srv/shared"], net: "shared",
    });
    const lent = lentPaths(plan, setup);
    expect(lent.filter((entry) => entry.access === "rw").map((entry) => entry.path)).toEqual([
      join(data, "task-workspaces", "bot-1", "thread-1"), join(data, "workspaces", "bot-1"), "/srv/shared",
    ]);
    expect(lent).toContainEqual({ path: join(home, ".config", "tool.json"), access: "ro" });
  });

  it("copies each lent sign-in into the bot's HOME as the bots' user, after the folders the engine needs", () => {
    const botHome = botHomeFor(data);
    const homed = { folders: [join(botHome, ".fluffybot-folders", "CODEX_HOME-abc")], shared: [
      { source: join(home, ".claude", ".credentials.json"), target: join(botHome, ".claude", ".credentials.json") },
      { source: join(data, "accounts", "a", ".credentials.json"), target: join(botHome, "x", ".credentials.json") },
    ] };
    const argv = withSignIns(homed, (source) => lendable(source, data), ["/usr/local/bin/claude", "-p"]);
    expect(argv).toEqual(["/bin/sh", "-c", SIGN_IN_COPY, "fluffybot-sign-ins",
      "", join(botHome, ".fluffybot-folders", "CODEX_HOME-abc"),
      join(home, ".claude", ".credentials.json"), join(botHome, ".claude", ".credentials.json"),
      "--", "/usr/local/bin/claude", "-p"]);
    expect(withSignIns({ folders: [], shared: [] }, () => true, ["/bin/true"])).toEqual(["/bin/true"]);
    expect(SIGN_IN_COPY).not.toContain(home);
  });
});

const others = (process.getgroups?.() ?? []).filter((group) => group !== process.getgid?.());
const ids = { uid: process.getuid?.() ?? -1, gid: others[0] ?? -1 };

describe.skipIf(process.platform !== "linux" || others.length === 0)("giving paths to the bots' group (a group this test's user is in)", () => {
  const base = join(root, "grants");
  const dataDir = join(base, "data");

  it("gives a turn folder read-write with new files joining the group, and lets the group only pass through the folders above", () => {
    const turn = join(dataDir, "task-workspaces", "bot-1", "thread-1");
    mkdirSync(turn, { recursive: true, mode: 0o700 });
    chmodSync(join(dataDir, "task-workspaces"), 0o750);
    grantToBots(turn, "rw", ids);
    const folder = statSync(turn);
    expect(folder.gid).toBe(ids.gid);
    expect(folder.mode & 0o7777).toBe(0o3770);
    for (const above of [join(dataDir, "task-workspaces", "bot-1"), join(dataDir, "task-workspaces"), dataDir]) {
      const stats = statSync(above);
      expect(stats.gid, above).toBe(ids.gid);
      expect(stats.mode & 0o070, above).toBe(0o010);
    }
  });

  it("gives a file read-only without write, and leaves a link and its target alone", () => {
    const secret = join(dataDir, "config.json");
    writeFileSync(secret, "{}", { mode: 0o600 });
    const before = statSync(secret);
    const soul = join(dataDir, "bots", "bot-1", "SOUL.md");
    mkdirSync(join(dataDir, "bots", "bot-1"), { recursive: true, mode: 0o700 });
    writeFileSync(soul, "soul", { mode: 0o600 });
    grantToBots(soul, "ro", ids);
    expect(statSync(soul).mode & 0o777).toBe(0o640);
    const signIn = join(dataDir, "sign-in.json");
    writeFileSync(signIn, "{}", { mode: 0o660 });
    chmodSync(signIn, 0o660);
    grantToBots(signIn, "ro", ids);
    expect(statSync(signIn).mode & 0o777).toBe(0o640);
    const link = join(dataDir, "task-workspaces", "bot-1", "thread-1", "sneaky");
    symlinkSync(secret, link);
    grantToBots(link, "rw", ids);
    expect(statSync(secret).gid).toBe(before.gid);
    expect(statSync(secret).mode).toBe(before.mode);
  });

  it("seals installed engine code: the group may read and run it, nobody but the server may change it", () => {
    const engines = join(dataDir, "tools", "npm");
    mkdirSync(join(engines, "bin"), { recursive: true, mode: 0o777 });
    writeFileSync(join(engines, "bin", "engine"), "#!/bin/sh\n", { mode: 0o777 });
    writeFileSync(join(engines, "package.json"), "{}", { mode: 0o666 });
    chmodSync(join(engines, "bin", "engine"), 0o777);
    chmodSync(join(engines, "package.json"), 0o666);
    const result = sealEngineCode(engines, ids);
    expect(result).toEqual({ sealed: 4, removed: [] });
    expect(statSync(join(engines, "bin")).mode & 0o7777).toBe(0o755);
    expect(statSync(join(engines, "bin", "engine")).mode & 0o777).toBe(0o755);
    expect(statSync(join(engines, "package.json")).mode & 0o777).toBe(0o644);
    expect(statSync(join(engines, "package.json")).gid).toBe(ids.gid);
  });
});

describe("a bot spawn handed to the helper", () => {
  it("becomes the client reading a server-only order file with the box's environment and a broker token", () => {
    const orders = join(root, "orders");
    const minted: Array<Record<string, unknown>> = [];
    const runner = new UserRunner({
      socket: "/run/fluffybot-box/helper.sock", gid: 4243, uid: 4241, dataDir: data, home, codeRoots: ["/app"], engineRoots: [], orders,
      denyEnv: new Set(["COMPOSIO_API_KEY"]), node: "/usr/local/bin/node",
      broker: { port: 41234, mintForProcess: (input) => { minted.push(input); return { token: `fluffybot_t0_${String(minted.length).repeat(48)}` }; }, revoke: () => {} },
    });
    const cwd = join(data, "task-workspaces", "bot-1", "thread-1");
    const wrapped = runner.wrap({
      command: "/usr/local/bin/claude", args: ["-p"], cwd,
      env: { PATH: "/usr/bin", HOME: home, ANTHROPIC_API_KEY: "sk-ant-real", COMPOSIO_API_KEY: "composio", FLUFFYBOT_BOX_HELPER: "/run/x", FLUFFYBOT_LICENSE_KEY: "lic", SOMETHING_ELSE: "x" },
    });
    expect(wrapped.command).toBe("/usr/local/bin/node");
    expect(wrapped.args).toEqual([USER_CLIENT_SCRIPT]);
    expect(Object.keys(wrapped.env)).toEqual([BOX_ORDER_ENV]);
    const file = wrapped.env[BOX_ORDER_ENV]!;
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const order = JSON.parse(readFileSync(file, "utf8")) as ClientOrder;
    expect(order.socket).toBe("/run/fluffybot-box/helper.sock");
    const botHome = botHomeFor(data);
    expect(order.argv.slice(0, 4)).toEqual(["/bin/sh", "-c", SIGN_IN_COPY, "fluffybot-sign-ins"]);
    expect(order.argv.slice(-3)).toEqual(["--", "/usr/local/bin/claude", "-p"]);
    const signIn = order.argv.indexOf(join(home, ".claude", ".credentials.json"));
    expect(order.argv[signIn + 1]).toBe(join(botHome, ".claude", ".credentials.json"));
    const copiedTo = order.argv.flatMap((arg, at) => arg.startsWith(`${home}/`) && !arg.startsWith(data) ? [order.argv[at + 1]!] : []);
    expect(copiedTo.length).toBeGreaterThan(1);
    for (const target of copiedTo) expect(target.startsWith(`${botHome}/`), target).toBe(true);
    expect(order.env.HOME).toBe(botHome);
    expect(order.cwd).toBe(cwd);
    expect(order.env.ANTHROPIC_API_KEY).toBe(wrapped.token);
    expect(order.env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:41234/b/${wrapped.token}/anthropic`);
    expect(JSON.stringify(order)).not.toContain("sk-ant-real");
    for (const name of ["COMPOSIO_API_KEY", "FLUFFYBOT_BOX_HELPER", "FLUFFYBOT_LICENSE_KEY", "SOMETHING_ELSE"]) expect(order.env, name).not.toHaveProperty(name);
    expect(minted.at(-1)).toMatchObject({ botId: "bot-1", threadId: "thread-1" });
  });
});

describe("where a bot spawn runs and what HOME it gets", () => {
  const runner = new UserRunner({ socket: "/run/x.sock", gid: 4243, uid: 4241, dataDir: data, home, codeRoots: ["/app"], engineRoots: [], orders: join(root, "orders-2"), denyEnv: new Set(), broker: null, node: "/usr/local/bin/node" });
  const order = (request: Parameters<UserRunner["wrap"]>[0]) => JSON.parse(readFileSync(runner.wrap(request).env[BOX_ORDER_ENV]!, "utf8")) as ClientOrder;

  it("never in the server's HOME or code: the bot's own HOME instead", () => {
    for (const cwd of [undefined, home, join(home, "projects"), "/app", "/usr/lib"]) {
      expect(order({ command: "/bin/true", args: [], ...(cwd ? { cwd } : {}), env: { HOME: home } }).cwd, String(cwd)).toBe(botHomeFor(data));
    }
    expect(order({ command: "/bin/true", args: [], cwd: "/tmp/fluffybot-acp-models-x", env: { HOME: home } }).cwd).toBe("/tmp/fluffybot-acp-models-x");
  });

  it("moves the engines' folders the environment names into the bot's HOME, and a Team Cloud audience into its own", () => {
    const team = join(data, "engine-homes", "team");
    const seen = order({ command: "/bin/true", args: [], env: { HOME: team, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(data, "accounts", "a") }, home: team, shared: [{ source: join(home, ".claude", ".credentials.json"), target: join(team, ".claude", ".credentials.json") }] });
    const botHome = botHomeFor(data, team);
    expect(botHome).toBe(join(data, "bot-homes", "team"));
    expect(seen.env.HOME).toBe(botHome);
    expect(seen.env.CODEX_HOME).toBe(join(botHome, ".codex"));
    expect(seen.env.CLAUDE_CONFIG_DIR!.startsWith(join(botHome, ".fluffybot-folders"))).toBe(true);
    expect(seen.argv).not.toContain(join(team, ".claude", ".credentials.json"));
    expect(seen.argv).not.toContain(join(data, "accounts", "a", ".credentials.json"));
  });
});
