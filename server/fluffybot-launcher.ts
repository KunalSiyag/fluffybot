// FluffyBot container entry: the server, plus a cloud computer adapter (GMI Agentbox or instabox) and the Discord bridge
// when they are configured, in one image so a single container runs all of FluffyBot. Each child restarts on its own with
// backoff.
//
// The adapter's token is generated once and kept on the data volume; the server gets it as BOX_TOKEN with FLUFFYBOT_BOAT_API
// pointing at the adapter, so bots' cloud computers become Agentbox sandboxes or instabox machines. The bridge gets a client-scope token
// minted from this server on first boot, so it can chat and answer cards but never change settings.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { adoptLegacyEnv } from "../shared/brand.ts";
import { EXPO_USERNAME_PATTERN, FLUFFYBOT_RELEASE, handoverCandidates, type HandoverVerdict, releaseNumber } from "../shared/gmi-fluffybot.ts";
import { createHandover, type Handover, HANDOVER_PORT, handoverOrigin } from "./fluffybot-handover.ts";
import { HOME_BACKUP_FILES, type HomeBackup, homeBackupFromEnv } from "./fluffybot-home-backup.ts";
import { createGmiAuth, gmiAuthConfigFromEnv, gmiKeyHash, readKnownGmiKeys } from "./gmi-auth.ts";
import { clearRecordsFromOtherMachines } from "./data-dir-lease.ts";
import { adoptLegacyHome, STATE_DIR_NAME } from "./fluffybot-legacy-home.ts";
import { defaultDataDir } from "./legacy-data-dir.ts";
import { lockVolume, type VolumeLockResult } from "./volume-lock.ts";

export interface LaunchPlan {
  serverEnv: NodeJS.ProcessEnv;
  adapter: { env: NodeJS.ProcessEnv; name: "agentbox adapter" | "instabox adapter"; script: "agentbox/main.js" | "instabox/main.js" } | null;
  bridge: { env: NodeJS.ProcessEnv; tokenFile: string } | null;
  /** The Caddy edge: the only listener the network may reach (deploy/fluffybot/Caddyfile). */
  edge: {
    port: string;
    /** The Expo account the phone app is served for: Expo Go on an iPhone opens it only when signed in to that account. */
    expoUsername: string;
  };
  /** Inference or cloud computers still wait for the GMI key someone signs in with. */
  needsGmiKey: boolean;
  notes: string[];
}

const GMI_INFERENCE_URL = "https://api.gmi-serving.com/v1";

export function gmiKeyFile(stateDir: string): string {
  return join(stateDir, "gmi-key");
}

export function knownGmiKeysFile(stateDir: string): string {
  return join(stateDir, "gmi-known-keys");
}

export function readSavedGmiKey(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

const ADAPTER_PORT = "8790";
/** Longer than the server's own shutdown (server/graceful-shutdown.ts: 6s of cleanup, then a 1s store flush). */
const STOP_DEADLINE_MS = 12_000;
/** Inside the 20s stop grace compose.fluffybot.yml gives: the server's shutdown, then the last home backup. */
const STOP_WITH_BACKUP_DEADLINE_MS = 18_000;

/** What every child keeps from the container: how to run, never a credential. */
const RUNTIME = /^(PATH|HOME|USER|LANG|LC_[A-Z]+|TZ|TMPDIR|NODE_[A-Z_]+|DO_NOT_TRACK|SSL_CERT_(FILE|DIR)|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy)$/;

/** The environment a child sees: the runtime plus the names it needs, so a new secret never leaks into it by default. */
export function only(env: NodeJS.ProcessEnv, keep: RegExp): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && (RUNTIME.test(name) || keep.test(name))));
}

const ADAPTER_ENV = /^(GMI_AGENTBOX_[A-Z_]+|FLUFFYBOT_AGENTBOX_[A-Z_]+|FLUFFYBOT_ADAPTER_[A-Z_]+)$/;
const INSTABOX_ENV = /^(INSTABOX_API_KEY|INSTABOX_API_URL|FLUFFYBOT_INSTABOX_[A-Z_]+|FLUFFYBOT_ADAPTER_[A-Z_]+)$/;
const BRIDGE_ENV = /^(DISCORD_[A-Z_]+|FLUFFYBOT_DISCORD_BOT_ID|FLUFFYBOT_PUBLIC_BOT_ID|FLUFFYBOT_PUBLIC_APP_URL|FLUFFYBOT_DISCORD_[A-Z_]+)$/;

/** What to run, from the environment and the GMI key saved at the first sign-in; `adapterToken` is the adapter secret. */
export function launchPlan(env: NodeJS.ProcessEnv, stateDir: string, adapterToken: string, savedGmiKey = ""): LaunchPlan {
  const notes: string[] = [];
  const serverEnv: NodeJS.ProcessEnv = {
    ...env,
    FLUFFYBOT_GMI_KEY_FILE: env.FLUFFYBOT_GMI_KEY_FILE?.trim() || gmiKeyFile(stateDir),
    FLUFFYBOT_GMI_KNOWN_KEYS_FILE: knownGmiKeysFile(stateDir),
  };
  let adapter: LaunchPlan["adapter"] = null;
  const agentboxKey = env.GMI_AGENTBOX_API_KEY?.trim() || savedGmiKey;
  const wantsAgentbox = Boolean(agentboxKey);
  if (agentboxKey) serverEnv.FLUFFYBOT_GMI_KEY_SHA256 = gmiKeyHash(agentboxKey);
  const instaboxKey = env.INSTABOX_API_KEY?.trim() ?? "";
  const port = env.FLUFFYBOT_ADAPTER_PORT?.trim() || ADAPTER_PORT;
  const local = { FLUFFYBOT_ADAPTER_HOST: "127.0.0.1", FLUFFYBOT_ADAPTER_PORT: port, FLUFFYBOT_ADAPTER_TOKEN: adapterToken };
  if (instaboxKey) {
    adapter = { name: "instabox adapter", script: "instabox/main.js", env: { ...only(env, INSTABOX_ENV), INSTABOX_API_KEY: instaboxKey, ...local } };
    serverEnv.FLUFFYBOT_BOAT_API = `http://127.0.0.1:${port}`;
    serverEnv.BOX_TOKEN = adapterToken;
    notes.push(`Cloud computers: instabox through the local adapter${wantsAgentbox && env.FLUFFYBOT_AGENTBOX_AGENT?.trim() ? " (INSTABOX_API_KEY is set, so GMI Agentbox is not used)" : ""}.`);
  } else if (wantsAgentbox && !env.FLUFFYBOT_AGENTBOX_AGENT?.trim()) {
    notes.push("GMI_AGENTBOX_API_KEY is set but FLUFFYBOT_AGENTBOX_AGENT is not: cloud computers stay off (see sandbox/README.md).");
  } else if (wantsAgentbox) {
    adapter = { name: "agentbox adapter", script: "agentbox/main.js", env: { ...only(env, ADAPTER_ENV), GMI_AGENTBOX_API_KEY: agentboxKey, ...local } };
    serverEnv.FLUFFYBOT_BOAT_API = `http://127.0.0.1:${port}`;
    serverEnv.BOX_TOKEN = adapterToken;
    notes.push("Cloud computers: GMI Agentbox through the local adapter.");
  } else if (env.FLUFFYBOT_AGENTBOX_AGENT?.trim()) {
    notes.push("Cloud computers: waiting for a GMI key (sign in once with yours in the phone or desktop app).");
  } else {
    notes.push("Cloud computers: off (set INSTABOX_API_KEY, or GMI_AGENTBOX_API_KEY and FLUFFYBOT_AGENTBOX_AGENT, to turn them on).");
  }
  // GMI injects the inference key into every container task; the server speaks OPENAI_COMPAT_*.
  if (!env.OPENAI_COMPAT_API_KEY?.trim() && env.GMI_MAAS_API_KEY?.trim()) {
    serverEnv.OPENAI_COMPAT_API_KEY = env.GMI_MAAS_API_KEY.trim();
    notes.push("Inference: the injected GMI_MAAS_API_KEY supplies OPENAI_COMPAT_API_KEY.");
  }
  if (!env.OPENAI_COMPAT_URL?.trim() && env.GMI_MAAS_BASE_URL?.trim()) {
    serverEnv.OPENAI_COMPAT_URL = env.GMI_MAAS_BASE_URL.trim();
  }
  if (!serverEnv.OPENAI_COMPAT_API_KEY?.trim() && agentboxKey) {
    serverEnv.OPENAI_COMPAT_API_KEY = agentboxKey;
    serverEnv.OPENAI_COMPAT_URL ||= GMI_INFERENCE_URL;
    notes.push(env.GMI_AGENTBOX_API_KEY?.trim() ? "Inference: the GMI key this FluffyBot was set up with." : "Inference: the GMI key saved at the first sign-in.");
  }
  const inferenceWaits = !serverEnv.OPENAI_COMPAT_API_KEY?.trim();
  if (inferenceWaits) notes.push("Inference: waiting for a GMI key (sign in once with yours in the phone or desktop app).");

  // The server never needs the Agentbox or instabox key, the Discord token, or the injected key under its GMI name; keep
  // each secret in the one process that uses it.
  for (const name of ["GMI_AGENTBOX_API_KEY", "INSTABOX_API_KEY", "DISCORD_BOT_TOKEN", "GMI_MAAS_API_KEY"]) delete serverEnv[name];

  let bridge: LaunchPlan["bridge"] = null;
  if (env.DISCORD_BOT_TOKEN?.trim()) {
    const tokenFile = env.FLUFFYBOT_TOKEN_FILE?.trim() || join(stateDir, "discord-client-token");
    // Never FLUFFYBOT_TOKEN: the bridge holds the client-scope token minted for it, whatever else the container has.
    const bridgeEnv: NodeJS.ProcessEnv = {
      ...only(env, BRIDGE_ENV),
      FLUFFYBOT_URL: `http://127.0.0.1:${env.FLUFFYBOT_PORT?.trim() || "8799"}`,
      FLUFFYBOT_TOKEN_FILE: tokenFile,
      FLUFFYBOT_DISCORD_STATE: env.FLUFFYBOT_DISCORD_STATE?.trim() || join(stateDir, "discord-state.json"),
    };
    bridge = { env: bridgeEnv, tokenFile };
    notes.push("Discord: on.");
  } else {
    notes.push("Discord: off (set DISCORD_BOT_TOKEN, DISCORD_APP_ID and DISCORD_OWNER_IDS).");
  }
  const needsGmiKey = inferenceWaits || (!adapter && Boolean(env.FLUFFYBOT_AGENTBOX_AGENT?.trim()) && !agentboxKey);
  return { serverEnv, adapter, bridge, edge: edgePlan(env, notes), needsGmiKey, notes };
}

export function edgePlan(env: NodeJS.ProcessEnv, notes: string[] = []): LaunchPlan["edge"] {
  let expoUsername = env.FLUFFYBOT_EXPO_USERNAME?.trim() ?? "";
  if (expoUsername && !EXPO_USERNAME_PATTERN.test(expoUsername)) {
    notes.push("Phone app: FLUFFYBOT_EXPO_USERNAME is not an Expo account name, so it is ignored.");
    expoUsername = "";
  }
  if (!expoUsername) notes.push("Phone app: no Expo account is set (FLUFFYBOT_EXPO_USERNAME), so Expo Go on an iPhone will not open it.");
  return { port: env.FLUFFYBOT_EDGE_PORT?.trim() || "8080", expoUsername };
}

/** The GMI key this container runs on: the one it was set up with, else the one saved at the first sign-in. */
export function containerGmiKey(env: NodeJS.ProcessEnv, keyFile: string): string {
  return env.GMI_AGENTBOX_API_KEY?.trim() || readSavedGmiKey(keyFile);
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
export function supervise(name: string, start: () => ChildProcess, log: (line: string) => void): { stop(): Promise<void> } {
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
      const running = child;
      if (!running || running.exitCode !== null || running.signalCode !== null) return Promise.resolve();
      return new Promise((resolve) => {
        running.once("exit", () => resolve());
        running.kill("SIGTERM");
      });
    },
  };
}

/** The one bot this container exists to run, created on a fresh home. The marker keeps a bot the owner deleted deleted. */
export async function ensureBot(port: string, env: NodeJS.ProcessEnv, markerFile: string, log: (line: string) => void): Promise<void> {
  if (existsSync(markerFile)) return;
  const api = `http://127.0.0.1:${port}`;
  try {
    const listed = await fetch(`${api}/api/bots`, { signal: AbortSignal.timeout(10_000) });
    if (!listed.ok) {
      log(`bot provisioning: listing bots failed (${listed.status}); retrying on the next start`);
      return;
    }
    const body = (await listed.json()) as { bots?: unknown[] };
    if (!Array.isArray(body.bots)) {
      log("bot provisioning: unexpected /api/bots response; retrying on the next start");
      return;
    }
    if (body.bots.length > 0) {
      writeFileSync(markerFile, "present\n", { mode: 0o600 });
      return;
    }
    const title = env.FLUFFYBOT_BOT_TITLE?.trim() || "FluffyBot";
    const model = env.OPENAI_COMPAT_MODEL?.trim();
    const created = await fetch(`${api}/api/bots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: title, ...(model ? { model: `openaiCompat/${model}` } : {}), approvalMode: "ask", computer: "cloud" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (created.ok) {
      log(`created the "${title}" bot: cloud computer, ask approvals${model ? `, model ${model}` : ""}.`);
      writeFileSync(markerFile, "created\n", { mode: 0o600 });
    } else {
      log(`bot provisioning: creation failed (${created.status}): ${(await created.text()).slice(0, 200)}`);
    }
  } catch (error) {
    log(`bot provisioning failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A remote browser signs in with a one-time code typed at /pair. Log one per boot: the task logs are the only
 * console a GMI container has. Whoever redeems a code first gets the session, so the logs stay account-private —
 * the same trust as `fluffybot serve` printing it on a host terminal. */
export async function logPairingCode(port: string, log: (line: string) => void): Promise<void> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/pairing`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "fluffybot owner" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      log(`pairing code: minting failed (${res.status})`);
      return;
    }
    const body = (await res.json()) as { code?: string; expiresAt?: number };
    if (!body.code) {
      log("pairing code: the server answered without a code");
      return;
    }
    log(`pairing code for the web app: ${body.code} (single use, expires ${new Date(body.expiresAt ?? 0).toLocaleTimeString()}) — open /pair on this server's address and type it`);
  } catch (error) {
    log(`pairing code: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What a stop signal runs: the writers stop, then the home they left is backed up while everything else stops. */
export async function stopAll(stopWriters: () => Promise<void>, others: Array<{ stop(): Promise<void> }>, homeBackup: Pick<HomeBackup, "finalBackup"> | null): Promise<void> {
  await Promise.all([homeBackup ? homeBackup.finalBackup(stopWriters) : stopWriters(), ...others.map((other) => other.stop())]);
}

/**
 * A restored home knows only the bots its backup had, so a cloud computer made later for a newer bot belongs to none of
 * them, and GMI bills it until it is deleted. The server lists such computers as left behind.
 */
export async function reportUnlinkedComputers(port: string, log: (line: string) => void, fetcher: typeof fetch = fetch): Promise<void> {
  const cannot = (why: string) => log(`home backup: could not check for cloud computers that belong to no bot: ${why}`);
  try {
    const res = await fetcher(`http://127.0.0.1:${port}/api/computers/boxes`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return cannot(`the server answered ${res.status}`);
    const body = (await res.json()) as { configured?: boolean; available?: boolean; problem?: string | null; instances?: Array<{ boxId?: string; name?: string; orphaned?: boolean }> };
    if (body.configured === false) return;
    if (!body.available || !Array.isArray(body.instances)) return cannot(body.problem || "the server could not list them");
    const unlinked = body.instances.filter((instance) => instance.orphaned);
    if (!unlinked.length) return;
    const one = unlinked.length === 1;
    log(`home backup: ${unlinked.length} cloud computer${one ? " belongs" : "s belong"} to no bot (made after the restored backup, or left by a deleted bot) and still bill${one ? "s" : ""}: `
      + `${unlinked.map((instance) => `${instance.name} (${instance.boxId})`).join(", ")}; delete ${one ? "it" : "them"} under Settings, Cloud desktops`);
  } catch (error) {
    cannot(error instanceof Error ? error.message : String(error));
  }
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

const isInside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** Locks the data volume for this container's life, or says why it could not. */
export function holdHome(home: string, log: (line: string) => void, lock: (home: string) => VolumeLockResult = lockVolume): boolean {
  let locked: VolumeLockResult;
  try {
    locked = lock(home);
  } catch (error) {
    locked = { ok: false, busy: false, why: error instanceof Error ? error.message : String(error) };
  }
  if (!locked.ok) log(`the data volume is not locked (${locked.why}), so a lease an earlier container left stays`);
  return locked.ok;
}

/**
 * Removes the data-directory leases earlier containers left. Security: only while this process holds the volume lock,
 * since a lease another container wrote cannot otherwise be told from a live one.
 */
export function clearEarlierContainers(dataDir: string, log: (line: string) => void, clear = clearRecordsFromOtherMachines): void {
  try {
    for (const record of clear(dataDir)) log(`removed ${basename(record.path)}, left by container ${record.host}`);
  } catch (error) {
    log(`could not clear leases earlier containers left: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const CANNOT_SEND: Record<Exclude<HandoverVerdict, "yes" | "self">, string> = {
  "too-old": "it is from before updates kept data",
  "other-key": "it refused this GMI key",
  busy: "it is already moving its home",
  unreachable: "it cannot be reached from here",
};
const LIST_ATTEMPTS = 6;
const LIST_RETRY_MS = 15_000;

/**
 * The FluffyBot whose home this one takes before it starts: the one FLUFFYBOT_HANDOVER_FROM names, or, for a FluffyBot set up
 * with FLUFFYBOT_HANDOVER=previous that has never run, the person's other FluffyBot that can send it. An older one this
 * container cannot reach is waited for too: the app that started this one can carry the home across.
 */
export async function homeToAdopt(
  env: NodeJS.ProcessEnv,
  stateDir: string,
  handover: Pick<Handover, "settled" | "status">,
  log: (line: string) => void,
  fetcher: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<string | null> {
  if (env.FLUFFYBOT_HANDOVER_FROM?.trim()) {
    const from = handoverOrigin(env.FLUFFYBOT_HANDOVER_FROM);
    if (!from) log("FLUFFYBOT_HANDOVER_FROM is not an https address, so no home is fetched");
    return from && !handover.settled(from) ? from : null;
  }
  if (env.FLUFFYBOT_HANDOVER?.trim() !== "previous" || existsSync(stateDir)) return null;
  const key = containerGmiKey(env, gmiKeyFile(stateDir));
  if (!key) return null;
  const options = { fetcher, self: handover.status().instance, ...(env.FLUFFYBOT_GMI_API?.trim() ? { apiBase: env.FLUFFYBOT_GMI_API.trim() } : {}) };
  let found = await handoverCandidates(key, options);
  for (let attempt = 1; !found.listed; attempt++) {
    if (attempt === LIST_ATTEMPTS) {
      log("handover: GMI did not list this account's FluffyBots, so no older home is taken");
      return null;
    }
    log(`handover: GMI did not list this account's FluffyBots (attempt ${attempt} of ${LIST_ATTEMPTS}); asking again in ${LIST_RETRY_MS / 1000}s`);
    await sleep(LIST_RETRY_MS);
    found = await handoverCandidates(key, options);
  }
  const ownRelease = releaseNumber(FLUFFYBOT_RELEASE.title);
  const older = found.boxes.filter((box) => releaseNumber(box.deployment) < ownRelease);
  for (const box of older) {
    if (box.verdict !== "yes" && box.verdict !== "self") log(`handover: ${box.deployment} (${box.origin}) cannot send its home here: ${CANNOT_SEND[box.verdict]}`);
  }
  const ready = found.boxes.filter((box) => box.verdict === "yes");
  if (ready.length > 1) log(`handover: ${ready.length} older FluffyBots can send their home; taking ${ready[0]!.origin}'s`);
  if (ready[0]) return ready[0].origin;
  const unreachable = older.find((box) => box.verdict === "unreachable");
  if (unreachable) log(`handover: waiting for ${unreachable.deployment}'s home, from it or from the app that started this FluffyBot`);
  return unreachable?.origin ?? null;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const env = process.env;
  const log = (line: string) => process.stderr.write(`[fluffybot] ${line}\n`);
  const adopted = adoptLegacyEnv(env);
  if (adopted.length) log(`settings read under their earlier names: ${adopted.join(", ")}`);
  const home = homedir();
  const dataDir = env.FLUFFYBOT_DATA_DIR || defaultDataDir(home);
  const stateDir = join(dataDir, STATE_DIR_NAME);
  const ownsVolume = isInside(home, dataDir) && holdHome(home, log);
  for (const move of adoptLegacyHome(home, dataDir, stateDir)) log(`moved ${move}`);
  env.FLUFFYBOT_DATA_DIR = dataDir;
  const keyFile = gmiKeyFile(stateDir);
  const port = env.FLUFFYBOT_PORT?.trim() || "8799";
  const node = (script: string, childEnv: NodeJS.ProcessEnv) => () =>
    spawn(process.execPath, [join(here, script)], { env: childEnv, stdio: "inherit" });

  // The edge runs as this user with no secrets: it only ever forwards to loopback. It starts first, so a newer FluffyBot
  // can reach the handover while nothing else runs.
  const edge = edgePlan(env);
  const edgeBin = env.FLUFFYBOT_EDGE_BIN?.trim() || "/usr/local/bin/caddy";
  const edgeChild = existsSync(edgeBin)
    ? supervise("edge", () => spawn(edgeBin, ["run", "--config", join(here, "..", "fluffybot.Caddyfile"), "--adapter", "caddyfile"], {
      env: {
        PATH: env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: "/tmp/fluffybot-edge",
        XDG_DATA_HOME: "/tmp/fluffybot-edge/data",
        XDG_CONFIG_HOME: "/tmp/fluffybot-edge/config",
        FLUFFYBOT_EDGE_PORT: edge.port,
        ...(edge.expoUsername ? { FLUFFYBOT_EXPO_USERNAME: edge.expoUsername } : {}),
      },
      stdio: "inherit",
    }), log)
    : null;
  if (!edgeChild) log(`edge: ${edgeBin} is not in this image; the web app stays on loopback`);

  let writers: Array<{ stop(): Promise<void> }> = [];
  let generation = 0;
  let handover: Handover | null = null;
  const homeBackup = homeBackupFromEnv(env, {
    root: home, stateDir, key: () => containerGmiKey(env, keyFile), knownKeys: () => readKnownGmiKeys(knownGmiKeysFile(stateDir)), log,
  });
  let restoredFromBackup = false;
  const stop = () => {
    setTimeout(() => process.exit(0), homeBackup ? STOP_WITH_BACKUP_DEADLINE_MS : STOP_DEADLINE_MS).unref();
    handover?.close();
    void stopAll(stopWriters, edgeChild ? [edgeChild] : [], homeBackup).then(() => process.exit(0));
  };

  /** Everything that writes under the home: the adapter, the server, and the bridge once the server answers. */
  const startWriters = () => {
    const mine = ++generation;
    if (ownsVolume) clearEarlierContainers(dataDir, log);
    homeBackup?.start();
    const plan = launchPlan(env, stateDir, readOrCreateSecret(join(stateDir, "adapter-token")), readSavedGmiKey(keyFile));
    for (const note of plan.notes) log(note);
    if (plan.adapter) writers.push(supervise(plan.adapter.name, node(plan.adapter.script, plan.adapter.env), log));
    writers.push(supervise("server", node("server-launcher.js", plan.serverEnv), log));
    if (plan.needsGmiKey) {
      // The platform restarts this container, which then starts inference and cloud computers with the saved key; the
      // pause lets the sign-in that saved it finish redeeming its pairing code first.
      const watch = setInterval(() => {
        if (mine !== generation) return clearInterval(watch);
        if (!readSavedGmiKey(keyFile)) return;
        clearInterval(watch);
        log("a GMI key was saved at sign-in; restarting in 20s to use it");
        setTimeout(() => { if (mine === generation) stop(); }, 20_000);
      }, 5_000);
      watch.unref();
    }
    void (async () => {
      if (!(await waitForServer(port))) {
        if (mine === generation) log("the server did not answer within 3 minutes; continuing without bot provisioning");
        return;
      }
      if (mine !== generation) return;
      await ensureBot(port, plan.serverEnv, join(stateDir, "bot-provisioned"), log);
      await logPairingCode(port, log);
      if (restoredFromBackup && plan.adapter) {
        restoredFromBackup = false;
        await reportUnlinkedComputers(port, log);
      }
      if (mine !== generation || !plan.bridge) return;
      const { tokenFile, env: bridgeEnv } = plan.bridge;
      const startBridge = node("discord-bridge/main.js", bridgeEnv);
      writers.push(supervise("discord bridge", () => {
        // A client-scope session for the bridge, minted by this server for itself (never printed), on every start that
        // finds none: the first boot, or after the file was removed because the session expired.
        if (!existsSync(tokenFile)) {
          const minted = spawnSync(process.execPath, [join(here, "fluffybot.js"), "connect", `http://127.0.0.1:${port}`, "--client", "--out", tokenFile],
            { env: { ...plan.serverEnv, FLUFFYBOT_PORT: port }, stdio: ["ignore", "ignore", "inherit"] });
          if (minted.status !== 0) log("could not mint the Discord bridge's client token; trying again when the bridge restarts");
        }
        return startBridge();
      }, log));
    })();
  };
  const stopWriters = async () => {
    generation++;
    await homeBackup?.stop();
    const stopping = writers;
    writers = [];
    await Promise.all(stopping.map((child) => child.stop()));
  };

  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);

  try {
    const gmiAuth = createGmiAuth({ config: gmiAuthConfigFromEnv({ ...env, FLUFFYBOT_GMI_AUTH: "1" })! });
    handover = createHandover({
      root: home, stateDir, key: () => containerGmiKey(env, keyFile), writers: { start: startWriters, stop: stopWriters }, log,
      sameAccount: async (key, origin) => (await gmiAuth.verify(key, origin)).ok,
    });
  } catch (error) {
    log(`handover: off (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!handover) {
    restoredFromBackup = (await homeBackup?.restoreIfEmpty()) === "restored";
    return startWriters();
  }
  await new Promise<void>((resolve, reject) => {
    handover!.server.once("error", reject);
    handover!.server.listen(Number(HANDOVER_PORT), "127.0.0.1", () => resolve());
  });

  if (handover.moved()) {
    const { movedTo } = handover.status();
    log(`this FluffyBot's home moved${movedTo ? ` to ${movedTo}` : ""}, so it stays stopped; delete this container in the GMI console`);
    return;
  }
  const from = await homeToAdopt(env, stateDir, handover, log);
  if ((!from || (await handover.adopt(from)) !== "adopted") && (await homeBackup?.restoreIfEmpty()) === "restored") {
    restoredFromBackup = true;
    try {
      const { backupAt } = JSON.parse(readFileSync(join(stateDir, HOME_BACKUP_FILES.state), "utf8")) as { backupAt?: unknown };
      if (typeof backupAt === "string") handover.noteRestored(backupAt);
    } catch {
      // the home is in place; only the note of which backup it came from is missing
    }
  }
  startWriters();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    process.stderr.write(`[fluffybot] could not start: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
