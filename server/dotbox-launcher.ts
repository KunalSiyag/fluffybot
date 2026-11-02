// Dotbox container entry: the server, plus the GMI Agentbox adapter and the Discord bridge when they are configured,
// in one image so a single GMI container instance runs all of Dotbox. Each child restarts on its own with backoff.
//
// The adapter's token is generated once and kept on the data volume; the server gets it as BOX_TOKEN with OMB_BOAT_API
// pointing at the adapter, so bots' cloud computers become Agentbox sandboxes. The bridge gets a client-scope token
// minted from this server on first boot, so it can chat and answer cards but never change settings.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface LaunchPlan {
  serverEnv: NodeJS.ProcessEnv;
  adapter: { env: NodeJS.ProcessEnv } | null;
  bridge: { env: NodeJS.ProcessEnv; tokenFile: string } | null;
  notes: string[];
}

const ADAPTER_PORT = "8790";

/** What every child keeps from the container: how to run, never a credential. */
const RUNTIME = /^(PATH|HOME|USER|LANG|LC_[A-Z]+|TZ|TMPDIR|NODE_[A-Z_]+|DO_NOT_TRACK|SSL_CERT_(FILE|DIR)|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy)$/;

/** The environment a child sees: the runtime plus the names it needs, so a new secret never leaks into it by default. */
export function only(env: NodeJS.ProcessEnv, keep: RegExp): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && (RUNTIME.test(name) || keep.test(name))));
}

const ADAPTER_ENV = /^(GMI_AGENTBOX_[A-Z_]+|DOTBOX_AGENTBOX_[A-Z_]+|DOTBOX_ADAPTER_[A-Z_]+)$/;
const BRIDGE_ENV = /^(DISCORD_[A-Z_]+|DOTBOX_BOT_ID|DOTBOX_PUBLIC_BOT_ID|DOTBOX_PUBLIC_APP_URL|DOTBOX_DISCORD_[A-Z_]+)$/;

/** What to run, from the environment alone; `adapterToken` is the saved (or new) adapter secret. */
export function launchPlan(env: NodeJS.ProcessEnv, stateDir: string, adapterToken: string): LaunchPlan {
  const notes: string[] = [];
  const serverEnv: NodeJS.ProcessEnv = { ...env };
  let adapter: LaunchPlan["adapter"] = null;
  const wantsAgentbox = Boolean(env.GMI_AGENTBOX_API_KEY?.trim());
  if (wantsAgentbox && !env.DOTBOX_AGENTBOX_AGENT?.trim()) {
    notes.push("GMI_AGENTBOX_API_KEY is set but DOTBOX_AGENTBOX_AGENT is not: cloud computers stay off (see sandbox/README.md).");
  } else if (wantsAgentbox) {
    const port = env.DOTBOX_ADAPTER_PORT?.trim() || ADAPTER_PORT;
    adapter = { env: { ...only(env, ADAPTER_ENV), DOTBOX_ADAPTER_HOST: "127.0.0.1", DOTBOX_ADAPTER_PORT: port, DOTBOX_ADAPTER_TOKEN: adapterToken } };
    serverEnv.OMB_BOAT_API = `http://127.0.0.1:${port}`;
    serverEnv.BOX_TOKEN = adapterToken;
    notes.push("Cloud computers: GMI Agentbox through the local adapter.");
  } else {
    notes.push("Cloud computers: off (set GMI_AGENTBOX_API_KEY and DOTBOX_AGENTBOX_AGENT to turn them on).");
  }
  // The server never needs the Agentbox key or the Discord token; keep each secret in the one process that uses it.
  for (const name of ["GMI_AGENTBOX_API_KEY", "DISCORD_BOT_TOKEN"]) delete serverEnv[name];

  let bridge: LaunchPlan["bridge"] = null;
  if (env.DISCORD_BOT_TOKEN?.trim()) {
    const tokenFile = env.OPENMAUSBOT_TOKEN_FILE?.trim() || join(stateDir, "discord-client-token");
    // Never OPENMAUSBOT_TOKEN: the bridge holds the client-scope token minted for it, whatever else the container has.
    const bridgeEnv: NodeJS.ProcessEnv = {
      ...only(env, BRIDGE_ENV),
      OPENMAUSBOT_URL: `http://127.0.0.1:${env.OMB_PORT?.trim() || "8799"}`,
      OPENMAUSBOT_TOKEN_FILE: tokenFile,
      DOTBOX_DISCORD_STATE: env.DOTBOX_DISCORD_STATE?.trim() || join(stateDir, "discord-state.json"),
    };
    bridge = { env: bridgeEnv, tokenFile };
    notes.push("Discord: on.");
  } else {
    notes.push("Discord: off (set DISCORD_BOT_TOKEN, DISCORD_APP_ID and DISCORD_OWNER_IDS).");
  }
  return { serverEnv, adapter, bridge, notes };
}

export function readOrCreateSecret(path: string): string {
  if (existsSync(path)) {
    const saved = readFileSync(path, "utf8").trim();
    if (saved.length >= 32) return saved;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(path, `${secret}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return secret;
}

/** Restarts a child that exits, waiting longer after each quick failure (1s doubling to 60s). */
export function supervise(name: string, start: () => ChildProcess, log: (line: string) => void): { stop(): void } {
  let child: ChildProcess | undefined;
  let stopped = false;
  let delay = 1_000;
  let timer: NodeJS.Timeout | undefined;
  const run = () => {
    const started = Date.now();
    child = start();
    child.once("exit", (code, signal) => {
      if (stopped) return;
      if (Date.now() - started > 60_000) delay = 1_000;
      log(`${name} exited (${signal ?? code}); restarting in ${Math.round(delay / 1000)}s`);
      timer = setTimeout(run, delay);
      delay = Math.min(delay * 2, 60_000);
    });
  };
  run();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      child?.kill("SIGTERM");
    },
  };
}

async function waitForServer(port: string, budgetMs = 180_000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3_000) });
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return false;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const env = process.env;
  const log = (line: string) => process.stderr.write(`[dotbox] ${line}\n`);
  const dataDir = env.OMB_DATA_DIR || join(homedir(), ".openmausbot");
  const stateDir = join(dataDir, "dotbox");
  const plan = launchPlan(env, stateDir, readOrCreateSecret(join(stateDir, "adapter-token")));
  for (const note of plan.notes) log(note);

  const node = (script: string, childEnv: NodeJS.ProcessEnv) => () =>
    spawn(process.execPath, [join(here, script)], { env: childEnv, stdio: "inherit" });
  const children: Array<{ stop(): void }> = [];
  if (plan.adapter) children.push(supervise("agentbox adapter", node("agentbox/main.js", plan.adapter.env), log));
  children.push(supervise("server", node("server-launcher.js", plan.serverEnv), log));

  if (plan.bridge) {
    const port = env.OMB_PORT?.trim() || "8799";
    if (!(await waitForServer(port))) log("the server did not answer within 3 minutes; starting the Discord bridge anyway");
    const { tokenFile, env: bridgeEnv } = plan.bridge;
    const startBridge = node("discord-bridge/main.js", bridgeEnv);
    children.push(supervise("discord bridge", () => {
      // A client-scope session for the bridge, minted by this server for itself (never printed), on every start that
      // finds none: the first boot, or after the file was removed because the session expired.
      if (!existsSync(tokenFile)) {
        const minted = spawnSync(process.execPath, [join(here, "openmausbot.js"), "connect", `http://127.0.0.1:${port}`, "--client", "--out", tokenFile],
          { env: { ...plan.serverEnv, OMB_PORT: port }, stdio: ["ignore", "ignore", "inherit"] });
        if (minted.status !== 0) log("could not mint the Discord bridge's client token; trying again when the bridge restarts");
      }
      return startBridge();
    }, log));
  }

  const stop = () => {
    for (const child of children) child.stop();
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    process.stderr.write(`[dotbox] could not start: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
