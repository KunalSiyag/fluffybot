// The Cloud home image's entry point: a root supervisor of two `fluffy` children, the server on 127.0.0.1:8799 and the Caddy
// edge on 0.0.0.0:8080, the only listener the network reaches, always forwarding X-Forwarded-*, so no remote request gets
// loopback trust. Secrets never ride a child's environment (/proc/<pid>/environ stays readable by the same user): the
// server reads them from an inherited pipe. Root runs and trusts only the image's code, never the volume's.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync, chownSync, constants, copyFileSync, existsSync, lstatSync, readFileSync, rmSync, statSync, type Stats,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adoptLegacyEnv } from "../shared/brand.ts";
import { LEGACY_CLOUD_HOME_MARKERS } from "../shared/legacy-names.ts";
import {
  CLOUD_HOME_MARKER, CLOUD_SECRETS_FD_ENV, cloudHomeConfiguration, cloudHomeHost, cloudHomeSecrets, prepareCloudHomeVolume,
  withoutCloudSecrets, withoutIgnoredCloudKeys, type CloudHomeConfig,
} from "./cloud-home.ts";
import { boxMemory, heapSizeArgs } from "./box-memory.ts";
import { clearRecordsFromOtherMachines } from "./data-dir-lease.ts";
import { holdVolume } from "./volume-lock.ts";
import { adoptLegacyDataDir, defaultDataDir } from "./legacy-data-dir.ts";
import { OOM_SCORE, protectSupervisor, spawnWithOomScore } from "./oom-score.ts";
import { restartPolicy } from "./restart.ts";

const SERVICE_USER = "fluffy";
const SECRETS_FD = 3;

/** uid/gid from /etc/passwd; Node has no getpwnam. */
export function passwdIds(passwd: string, name: string): { uid: number; gid: number } | null {
  for (const line of passwd.split("\n")) {
    const [user, , uid, gid] = line.split(":");
    if (user === name && /^\d+$/.test(uid ?? "") && /^\d+$/.test(gid ?? "")) return { uid: Number(uid), gid: Number(gid) };
  }
  return null;
}

/** An allow-list by name, so a secret the platform adds later never reaches the server. Every setting the image's ENV
 * gives the server belongs here too (docker-image.test.ts checks): without FLUFFYBOT_DUCKDB_DIR the server found neither the
 * 1Password SDK nor DuckDB, which the image keeps in /app/duckdb, and said 1Password was "not available in this build". */
const SERVER_ENV_NAMES = new Set([
  "PATH", "SHELL", "HOSTNAME", "LANG", "LANGUAGE", "TZ", "TERM", "TMPDIR", "NO_COLOR", "NODE_ENV", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "AGENT_BROWSER_EXECUTABLE_PATH", "FLUFFYBOT_STATIC_DIR", "FLUFFYBOT_DATA_DIR", "FLUFFYBOT_DUCKDB_DIR",
  "FLUFFYBOT_CLOUD_ROLE", "FLUFFYBOT_CLOUD_MACHINE_ID", "FLUFFYBOT_CLOUD_ADMIN_URL", "FLUFFYBOT_CLOUD_IMAGE", "FLUFFYBOT_PUBLIC_URL", "FLUFFYBOT_WEBHOOK_PUBLIC_URL",
  "FLUFFYBOT_CLOUD_TEAM_ID", "FLUFFYBOT_CLOUD_TEAM_NAME", "FLUFFYBOT_CLOUD_BOAT_URL", "FLUFFYBOT_CLOUD_VOICE_URL", "FLUFFYBOT_CLOUD_DECIDER_URL", "FLUFFYBOT_CLOUD_AI_URL", "FLUFFYBOT_CLOUD_X_URL", "FLUFFYBOT_TTS_DEFAULT_VOICE",
  "FLUFFYBOT_HIGHLEVEL_RELAY_URL", "FLUFFYBOT_COMPOSIO_BROKER_URL",
  // The bot box switch (server/bot-box/detect.ts): the Admin may turn a home's box off for support.
  "FLUFFYBOT_BOT_BOX",
  // An ended Cloud started only for its owner's export: the server runs frozen (server/move-freeze.ts).
  "FLUFFYBOT_CLOUD_EXPORT_ONLY",
]);
export function serverEnvironmentAllowed(name: string): boolean {
  return SERVER_ENV_NAMES.has(name) || name.startsWith("LC_");
}

/** Caddy duration for FLUFFYBOT_CLOUD_EDGE_HOLD: whole seconds, at most 120; anything else is no hold (0s). */
export function edgeHold(raw: string | undefined): string {
  const match = /^(\d{1,3})s$/.exec(raw?.trim() ?? "");
  return match && Number(match[1]) <= 120 ? `${Number(match[1])}s` : "0s";
}

/**
 * Who may name the client to the edge, and in which header (deploy/fly/Caddyfile). On Fly only Fly's proxy reaches the
 * edge, from its private ranges, and it overwrites Fly-Client-IP. On an own server any local process reaches the published
 * port, so only the Cloudflare tunnel, running in this home's own network namespace, may name a client, in
 * Cf-Connecting-IP; a header from any other peer is ignored. The address feeds the pairing lockout, never authorization.
 */
export function edgeClientAddress(env: NodeJS.ProcessEnv): { FLUFFYBOT_CLOUD_EDGE_CLIENT_IP_HEADER: string; FLUFFYBOT_CLOUD_EDGE_TRUSTED_PROXIES: string } {
  return env.FLY_APP_NAME?.trim()
    ? { FLUFFYBOT_CLOUD_EDGE_CLIENT_IP_HEADER: "Fly-Client-IP", FLUFFYBOT_CLOUD_EDGE_TRUSTED_PROXIES: "private_ranges" }
    : { FLUFFYBOT_CLOUD_EDGE_CLIENT_IP_HEADER: "Cf-Connecting-IP", FLUFFYBOT_CLOUD_EDGE_TRUSTED_PROXIES: "127.0.0.1/32 ::1/128" };
}

/** The server's data directory on the volume. */
export function cloudHomeDataDir(env: NodeJS.ProcessEnv, home: string): string {
  return env.FLUFFYBOT_DATA_DIR || posix.join(home, ".fluffybot");
}

/**
 * Locks the volume (`holdVolume`), confirms it is this Cloud's (`prepareCloudHomeVolume`), then clears the data-directory
 * records another machine or container left on it. With the volume locked no other home is running on it, and every
 * home the Admin makes on a kept volume (a resume, a restore, an export; a new container on an own server) is another
 * machine or container, so its records are always stale here: one a home destroyed mid-boot left (seen live Oct 23
 * 2026) made every later home exit at once refusing it. A lease from this one is the server's own to refuse or recover.
 * Returns what was cleared, for the log.
 */
export function prepareCloudHomeData(home: string, dataDir: string, machineId: string, lock: (home: string) => void = holdVolume) {
  lock(home);
  const copied = adoptLegacyCloudHomeMarker(home);
  let volume: ReturnType<typeof prepareCloudHomeVolume>;
  try {
    volume = prepareCloudHomeVolume(home, machineId);
  } catch (error) {
    if (copied) rmSync(copied, { force: true });
    throw error;
  }
  if (posix.resolve(dataDir) === posix.resolve(defaultDataDir(home))) adoptLegacyDataDir(dataDir);
  return { volume, cleared: clearRecordsFromOtherMachines(dataDir) };
}

/**
 * A volume an older release made carries its marker under an earlier name: it is copied to the current one, which the
 * volume check then reads, and the original stays for that release. Returns the copy it made, or null.
 */
export function adoptLegacyCloudHomeMarker(home: string): string | null {
  const marker = join(home, CLOUD_HOME_MARKER);
  if (existsSync(marker)) return null;
  const legacy = LEGACY_CLOUD_HOME_MARKERS.map((name) => join(home, name)).find((path) => {
    try {
      return lstatSync(path).isFile();
    } catch {
      return false;
    }
  });
  if (!legacy) return null;
  copyFileSync(legacy, marker, constants.COPYFILE_EXCL);
  return marker;
}

export function cloudHomeChildEnvironments(config: CloudHomeConfig, env: NodeJS.ProcessEnv, home: string) {
  const offered = withoutCloudSecrets(withoutIgnoredCloudKeys(env));
  const allowed = Object.fromEntries(Object.entries(offered).filter(([name, value]) => value !== undefined && serverEnvironmentAllowed(name)));
  const dropped = Object.keys(offered).filter((name) => !serverEnvironmentAllowed(name) && name !== "HOME").sort();
  const dataDir = cloudHomeDataDir(env, home);
  const server: NodeJS.ProcessEnv = {
    ...allowed, HOME: home, FLUFFYBOT_DATA_DIR: dataDir,
    // Node keys the entries by its own version and the file's hash, so a stale entry is never used after an image upgrade.
    NODE_COMPILE_CACHE: posix.join(dataDir, "cache", "node-compile"),
    FLUFFYBOT_PORT: "8799", FLUFFYBOT_WEBHOOK_PORT: "8800", FLUFFYBOT_PUBLIC_URL: config.publicOrigin,
    FLUFFYBOT_WEBHOOK_PUBLIC_URL: env.FLUFFYBOT_WEBHOOK_PUBLIC_URL || config.publicOrigin,
    [CLOUD_SECRETS_FD_ENV]: String(SECRETS_FD),
  };
  const edge: NodeJS.ProcessEnv = {
    PATH: env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp/fluffybot-edge",
    XDG_DATA_HOME: "/tmp/fluffybot-edge/data", XDG_CONFIG_HOME: "/tmp/fluffybot-edge/config",
    FLUFFYBOT_CLOUD_PUBLIC_HOST: cloudHomeHost(config),
    // A plan whose home sleeps: requests wait this long for the server while it starts (deploy/fly/Caddyfile). Unset: 0s.
    FLUFFYBOT_CLOUD_EDGE_HOLD: edgeHold(env.FLUFFYBOT_CLOUD_EDGE_HOLD),
    ...edgeClientAddress(env),
  };
  return { server, edge, secrets: cloudHomeSecrets(env), dropped };
}

/** What root does to the machine before anything runs as `fluffy` (docs/bot-box.md, "What each layer stops"): /proc hides
 * other users' processes (`hidepid=invisible`), so no `fluffy` process lists root's, and Fly's local API socket folder is
 * root's alone. Each step is one command; a failure is logged, never fatal, and FLUFFYBOT_CLOUD_HARDEN=0 skips them all. */
export function hardenHost(env: NodeJS.ProcessEnv, run: { exec: (command: string, args: string[]) => { status: number | null; stderr?: string }; chmod: (path: string, mode: number) => void; exists: (path: string) => boolean } = {
  exec: (command, args) => spawnSync(command, args, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 10_000 }), chmod: chmodSync, exists: existsSync,
}): string[] {
  if (env.FLUFFYBOT_CLOUD_HARDEN === "0") return ["hardening skipped (FLUFFYBOT_CLOUD_HARDEN=0)"];
  const notes: string[] = [];
  const remount = run.exec("mount", ["-o", "remount,hidepid=invisible", "/proc"]);
  notes.push(remount.status === 0 ? "/proc: hidepid=invisible" : `/proc: hidepid not applied (${String(remount.stderr ?? "").trim().split("\n")[0] || `exit ${remount.status}`})`);
  if (run.exists("/.fly")) {
    try { run.chmod("/.fly", 0o700); notes.push("/.fly: root only"); } catch (error) { notes.push(`/.fly: left as is (${error instanceof Error ? error.message : String(error)})`); }
  }
  return notes;
}

/** Each file and every folder above it must be root's and not writable by others, and never on the `fluffy`-owned volume:
 * otherwise `fluffy` could rewrite what runs as root at the next start. */
export function codeTrustProblem(files: readonly string[], home: string, stat: (path: string) => Pick<Stats, "uid" | "mode"> = statSync): string | null {
  const volume = posix.join(home, "/");
  for (const file of files) {
    if (file === home || file.startsWith(volume)) return `${file} is on the volume`;
    for (let path = file; ; path = dirname(path)) {
      let owner: Pick<Stats, "uid" | "mode">;
      try { owner = stat(path); } catch { return `${path} cannot be checked`; }
      if (owner.uid !== 0) return `${path} is not root's`;
      // A folder with the sticky bit (/tmp) lets nobody replace root's files.
      if (owner.mode & 0o022 && !(path !== file && owner.mode & 0o1000)) return `${path} is writable by others than root`;
      if (dirname(path) === path) break;
    }
  }
  return null;
}

/** Secrets go over an inherited pipe, never the environment; it is written and closed at once. */
export function spawnWithSecrets(command: string, args: string[], env: NodeJS.ProcessEnv, secrets: Record<string, string>,
  ids?: { uid: number; gid: number } | null, capture = false): ChildProcess {
  const child = spawn(command, args, { env,
    stdio: capture ? ["inherit", "pipe", "pipe", "pipe"] : ["inherit", "inherit", "inherit", "pipe"],
    ...(ids ? { uid: ids.uid, gid: ids.gid } : {}) });
  const pipe = child.stdio[SECRETS_FD] as NodeJS.WritableStream | null;
  pipe?.on("error", () => {});
  pipe?.end(JSON.stringify(secrets));
  return child;
}

export function startCloudHome(env: NodeJS.ProcessEnv = process.env) {
  process.umask(0o077);
  const config = cloudHomeConfiguration(env);
  if (!config) throw new Error("This image runs a My Cloud machine for FluffyBot Cloud; set its boot contract (docs/cloud-pro.md).");
  // Logged here once: the server child never sees what they are about.
  for (const warning of config.warnings) console.warn(`cloud home: ${warning}`);
  const home = env.HOME || "/data";
  const prepare = () => prepareCloudHomeData(home, cloudHomeDataDir(env, home), config.machineId);
  let prepared: ReturnType<typeof prepare>;
  let ids: { uid: number; gid: number } | null = null;
  if (process.getuid?.() === 0) {
    ids = passwdIds(readFileSync("/etc/passwd", "utf8"), SERVICE_USER);
    if (!ids) throw new Error(`The ${SERVICE_USER} user is missing from this image.`);
    if (process.platform === "linux") for (const note of hardenHost(env)) console.log(`cloud home: ${note}`);
    if (protectSupervisor()) console.log("cloud home: the supervisor is never stopped for memory");
    // Only the mount point changes owner; anything inside keeps its owner.
    const stat = statSync(home);
    if (stat.uid !== ids.uid || stat.gid !== ids.gid) chownSync(home, ids.uid, ids.gid);
    process.setgroups?.([]);
    // The volume is prepared as `fluffy`, so what it creates is theirs.
    process.setegid!(ids.gid);
    process.seteuid!(ids.uid);
    try { prepared = prepare(); } finally {
      process.seteuid!(0);
      process.setegid!(0);
    }
  } else {
    prepared = prepare();
  }
  for (const record of prepared.cleared) console.log(`cloud home: cleared a stale data-directory record machine ${record.host} (process ${record.pid}) left on this volume: ${record.path}`);
  const here = dirname(fileURLToPath(import.meta.url));
  const edgeBin = env.FLUFFYBOT_CLOUD_EDGE_BIN || "/usr/local/bin/caddy";
  const edgeConfig = env.FLUFFYBOT_CLOUD_EDGE_CONFIG || "/app/cloud/Caddyfile";
  if (ids) {
    const problem = codeTrustProblem([process.execPath, fileURLToPath(import.meta.url), join(here, "index.js"), edgeBin, edgeConfig], home);
    if (problem) throw new Error(`This image's code is not safe to run as root: ${problem}. Rebuild it with docker build --target cloud-home.`);
  }
  const { server, edge, secrets, dropped } = cloudHomeChildEnvironments(config, env, home);
  // Names only, never values: what the server does not get from here.
  if (dropped.length) console.log(`cloud home: not passed to the server: ${dropped.join(", ")}`);
  const children: ChildProcess[] = [];
  let stopping = false;
  const stop = (failed: boolean) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = failed ? 1 : 0;
    for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
    const force = setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill("SIGKILL"); }, 20_000);
    force.unref();
  };
  const watch = (child: ChildProcess, again?: (code: number | null) => boolean) => {
    children.push(child);
    child.once("error", () => stop(true));
    child.once("exit", (code) => {
      children.splice(children.indexOf(child), 1);
      if (!again?.(code)) stop(true);
    });
  };
  const policy = restartPolicy();
  const runServer = () => {
    watch(spawnWithOomScore(OOM_SCORE.server, () => spawnWithSecrets(process.execPath, [...heapSizeArgs(boxMemory().cgroupLimit, server.NODE_OPTIONS), join(here, "index.js")], server, secrets, ids)), (code) => {
      if (!policy.again(code, stopping)) return false;
      runServer();
      return true;
    });
  };
  runServer();
  watch(spawnWithOomScore(OOM_SCORE.edge, () => spawn(edgeBin, ["run", "--config", edgeConfig, "--adapter", "caddyfile"],
    { env: edge, stdio: "inherit", ...(ids ? { uid: ids.uid, gid: ids.gid } : {}) })));
  process.once("SIGTERM", () => stop(false));
  process.once("SIGINT", () => stop(false));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    adoptLegacyEnv(process.env);
    startCloudHome();
  } catch (error) {
    console.error(`Cloud home startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
