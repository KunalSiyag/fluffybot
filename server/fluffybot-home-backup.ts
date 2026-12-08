// A GMI container keeps nothing once the platform restarts or replaces it, and a FluffyBot the app creates has no data
// disk (GMI Sandbox API v2, read 2026-11-04), so the home lives on in the person's own GMI account instead: an encrypted
// copy written into a short-lived sandbox, kept as that sandbox's snapshot, and restored by a FluffyBot that boots empty.
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import {
  closeSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync,
  readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { backup as sqliteBackup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

import { AgentboxError, type AgentboxAgent } from "./agentbox/client.ts";
import { AgentboxV2Client, type TemplateSpec, templateSpecFromEnv } from "./agentbox/client-v2.ts";
import { ENGINE_FOLDERS } from "./engine-homes/layout.ts";
import { adoptLegacyLayout } from "./fluffybot-legacy-home.ts";
import { sessionsOpenMarker } from "./sessions.ts";
import {
  HOME_BACKUP_KEY_INFO, HOME_BACKUP_MAGIC, HOME_BACKUP_PARTS_DIR, HOME_BACKUP_WRAP_INFO, LEGACY_HOME_BACKUP_ROLES, LEGACY_SANDBOX_TEMPLATES,
} from "../shared/legacy-names.ts";

const MAGIC = Buffer.from(HOME_BACKUP_MAGIC);
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const BACKUP_PART_BYTES = 64 * 1024 ** 2;
export const MAX_BACKUP_BYTES = 8 * 1024 ** 3;
const ROLE = "fluffybot_home_backup";
/** Every metadata key that has marked a backup, newest first; a backup is written with the first. */
const ROLES: readonly string[] = [ROLE, ...LEGACY_HOME_BACKUP_ROLES];
const SANDBOX_DIR = HOME_BACKUP_PARTS_DIR;
const KEEP = 3;
const STATE_FILE = "home-backup.json";
const PINNED_FILE = "home-backup-pinned.json";
const SECRET_FILE = "home-backup-secret";
const STAGING = ".fluffybot-backup-incoming";
const SESSIONS_FILE = "sessions.json";
/**
 * Security: the session registry's open marker makes its next start drop account sessions, in case a revocation never
 * reached sessions.json. A backup copies sessions.json as it is on disk and a restore trusts that copy as a clean stop
 * would, so the marker is never packed or restored; on this disk it still guards a real crash. Open risk: a revocation
 * whose write failed (a full or failing disk) while a backup still succeeded comes back on restore, for as long as the
 * account's sign-in lists allow that session again.
 */
const SESSIONS_MARKER = sessionsOpenMarker(SESSIONS_FILE);
/** What every home the server has run on holds; a restore without one of them says so. */
const CORE_FILES = ["bots.json", "messages.db"];
const SWEEP_EVERY_MS = 10 * 60_000;

/** Folders that are made again on their own; leaving them out keeps a backup small. */
const SKIPPED_DIRS = new Set(["node_modules", ".cache", ".npm", "Cache", "Code Cache", "GPUCache", "ShaderCache", "GrShaderCache", ".fluffybot-handover-incoming", STAGING]);
/** Files that change every few seconds without meaning anything changed. */
const NOISE = /(\.lease|\.lock|\.pid|\.log|\.sock|-journal)$/;
const SQLITE_HEADER = Buffer.from("SQLite format 3\0");

export interface HomeBackupSnapshot { id: string; at: string; parts: number; sha256: string; idc: string | null; status: string; wraps: string[] }

/** The calls a backup makes on GMI's Sandbox API; the real client or the fake one in tests. */
export type BackupClient = Pick<AgentboxV2Client, "getAgent" | "ensureTemplate" | "launch" | "getSandbox" | "listSandboxes" | "deleteSandbox"
  | "execute" | "uploadFile" | "downloadFile" | "createSnapshot" | "getSnapshot" | "listSnapshots" | "deleteSnapshot">;

export interface HomeBackupOptions {
  /** The container's home (HOME, /data): everything under it is backed up. */
  root: string;
  /** The launcher's own folder inside root; its presence means the home is not empty. */
  stateDir: string;
  key: () => string;
  /** Other GMI keys of the same account this FluffyBot has seen; each backup can be opened with any of them. */
  knownKeys?: () => string[];
  client: (key: string) => BackupClient;
  /** The bots' computer Template, which backup sandboxes launch from too; one under an earlier name serves as well. */
  template: string;
  /** How to register `template` in an account that has none under any of its names. */
  templateSpec?: TemplateSpec;
  idc?: string;
  log: (line: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * How often to look for changes. A change is backed up once the home has been still for quietMs, or once it has kept
   * changing for minIntervalMs; backups start at least minIntervalMs apart unless an engine renewed its login.
   */
  checkEveryMs?: number;
  quietMs?: number;
  minIntervalMs?: number;
  /** How long a FluffyBot that boots empty keeps trying to restore before it starts without its home. */
  restoreForMs?: number;
}

function cryptoKey(secret: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret.trim(), "utf8"), salt, HOME_BACKUP_KEY_INFO, 32));
}

const WRAP_INFO = HOME_BACKUP_WRAP_INFO;
const MAX_WRAPS = 5;

/** The backup's own secret, sealed with one GMI key: whoever holds that key can open the backup. */
export function wrapSecret(secret: string, gmiKey: string): string {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(gmiKey.trim(), "utf8"), salt, WRAP_INFO, 32));
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const sealed = Buffer.concat([cipher.update(Buffer.from(secret, "utf8")), cipher.final()]);
  return Buffer.concat([salt, iv, sealed, cipher.getAuthTag()]).toString("base64url");
}

export function unwrapSecret(wrap: string, gmiKey: string): string | null {
  try {
    const raw = Buffer.from(wrap, "base64url");
    if (raw.length <= SALT_BYTES + IV_BYTES + TAG_BYTES) return null;
    const salt = raw.subarray(0, SALT_BYTES);
    const iv = raw.subarray(SALT_BYTES, SALT_BYTES + IV_BYTES);
    const tag = raw.subarray(raw.length - TAG_BYTES);
    const key = Buffer.from(hkdfSync("sha256", Buffer.from(gmiKey.trim(), "utf8"), salt, WRAP_INFO, 32));
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(raw.subarray(SALT_BYTES + IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function walk(root: string, visit: (path: string, rel: string) => void): void {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const path = join(dir, name);
      let stat;
      try {
        stat = lstatSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!SKIPPED_DIRS.has(name)) stack.push(path);
      } else if (stat.isFile()) {
        visit(path, relative(root, path));
      }
    }
  }
}

/** Changes when anything worth keeping under the home changes. */
export function homeFingerprint(root: string, ignore: readonly string[] = []): string {
  const lines: string[] = [];
  walk(root, (path, rel) => {
    if (NOISE.test(rel) || ignore.includes(rel)) return;
    try {
      const stat = statSync(path);
      lines.push(`${rel}\0${stat.size}\0${Math.trunc(stat.mtimeMs)}`);
    } catch {
      // gone between listing and reading
    }
  });
  return createHash("sha256").update(lines.sort().join("\n")).digest("hex");
}

function isSqlite(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(SQLITE_HEADER.length);
    return readSync(fd, head, 0, head.length, 0) === head.length && head.equals(SQLITE_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function run(command: string, args: string[], okCodes: number[] = [0]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let complaint = "";
    child.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-400); });
    child.once("error", reject);
    child.once("close", (code) => (okCodes.includes(code ?? 1) ? resolve() : reject(new Error(`${command} failed${complaint ? `: ${complaint.trim()}` : ` (${code})`}`))));
  });
}

/**
 * Packs the home into `out`: a tar of every file, where each SQLite database is a consistent copy taken with SQLite's
 * own backup (a running server writes to them while this reads), gzipped and sealed with AES-256-GCM.
 */
export async function packHome(root: string, secret: string, out: string, work: string): Promise<{ bytes: number; sha256: string }> {
  const copies = join(work, "databases");
  mkdirSync(copies, { recursive: true });
  const excluded: string[] = [];
  const databases: string[] = [];
  walk(root, (path, rel) => {
    if (/\.(db|sqlite3?)$/.test(rel) && isSqlite(path)) databases.push(rel);
  });
  for (const rel of databases) {
    const target = join(copies, rel);
    mkdirSync(join(target, ".."), { recursive: true });
    try {
      const source = new DatabaseSync(join(root, rel), { readOnly: true });
      try {
        await sqliteBackup(source, target);
      } finally {
        source.close();
      }
      excluded.push(rel, `${rel}-wal`, `${rel}-shm`, `${rel}-journal`);
    } catch {
      rmSync(target, { force: true });
    }
  }
  const excludeFile = join(work, "exclude");
  writeFileSync(excludeFile, [...[...SKIPPED_DIRS].map((name) => `*/${name}`), "*.sock", `*/${SESSIONS_MARKER}`, ...excluded.map((rel) => `./${rel}`)].join("\n"));
  const tarFile = join(work, "home.tar");
  // GNU tar exits 1 when a file changed while it was read; that file is in the archive as it was a moment later.
  await run("tar", ["-C", root, "-cf", tarFile, "--warning=no-file-changed", "--warning=no-file-removed", "--warning=no-file-ignored",
    "--exclude-from", excludeFile, "."], [0, 1]);
  const copied = databases.filter((rel) => existsSync(join(copies, rel)));
  if (copied.length) await run("tar", ["-C", copies, "-rf", tarFile, ...copied.map((rel) => `./${rel}`)]);

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", cryptoKey(secret, salt), iv);
  const sink = createWriteStream(out, { mode: 0o600 });
  sink.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(tarFile), createGzip({ level: 6 }), cipher, sink, { end: false });
  await new Promise<void>((resolve, reject) => sink.end(cipher.getAuthTag(), (error?: Error | null) => (error ? reject(error) : resolve())));
  rmSync(tarFile, { force: true });
  const bytes = statSync(out).size;
  if (bytes > MAX_BACKUP_BYTES) throw new Error(`the home is ${Math.round(bytes / 1024 ** 2)} MB packed, more than a backup holds`);
  return { bytes, sha256: await fileSha256(out) };
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/**
 * Opens a packed home and puts it in place of `root`'s contents. Throws, changing nothing, if it is not readable. With
 * `stateDir`, a home packed under the data folder's earlier names arrives under the current ones.
 */
export async function unpackHome(file: string, root: string, secret: string, stateDir?: string): Promise<void> {
  const size = statSync(file).size;
  const header = MAGIC.length + SALT_BYTES + IV_BYTES;
  if (size < header + TAG_BYTES) throw new Error("the backup is too short to be one");
  const fd = openSync(file, "r");
  const head = Buffer.alloc(header);
  const tag = Buffer.alloc(TAG_BYTES);
  try {
    readSync(fd, head, 0, header, 0);
    readSync(fd, tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    closeSync(fd);
  }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("this is not a FluffyBot home backup");
  const salt = head.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
  const iv = head.subarray(MAGIC.length + SALT_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", cryptoKey(secret, salt), iv);
  decipher.setAuthTag(tag);

  const staging = join(root, STAGING);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    const tar = spawn("tar", ["-C", staging, "-xf", "-"], { stdio: ["pipe", "ignore", "pipe"] });
    let complaint = "";
    tar.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-400); });
    const exited = new Promise<number>((resolve) => tar.once("close", (code) => resolve(code ?? 1)));
    // Security: GCM authenticates only at the end, so nothing extracted reaches the home until the tag has checked out.
    await pipeline(createReadStream(file, { start: header, end: size - TAG_BYTES - 1 }), decipher, createGunzip(), tar.stdin);
    if ((await exited) !== 0) throw new Error(`the backup could not be unpacked${complaint ? `: ${complaint.trim()}` : ""}`);
    if (stateDir) adoptLegacyLayout(staging, root, stateDir);
    for (const entry of readdirSync(staging)) {
      rmSync(join(root, entry), { recursive: true, force: true });
      renameSync(join(staging, entry), join(root, entry));
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Nothing but what a handover that gave up leaves behind: the server has never run on this home. */
function homeIsEmpty(stateDir: string): boolean {
  try {
    const data = dirname(stateDir);
    if (existsSync(data) && readdirSync(data).some((name) => name !== basename(stateDir))) return false;
    return !existsSync(stateDir) || readdirSync(stateDir).every((name) => name.startsWith("handover-"));
  } catch {
    return false;
  }
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function backupOf(snapshot: { id: string; status: string; idc: string | null; metadata: Record<string, string>; createdAt: string }): HomeBackupSnapshot | null {
  if (!ROLES.some((role) => snapshot.metadata[role] === "1")) return null;
  const parts = Number(snapshot.metadata.parts);
  if (!Number.isInteger(parts) || parts < 1 || !/^[0-9a-f]{64}$/.test(snapshot.metadata.sha256 ?? "")) return null;
  const wraps = Object.entries(snapshot.metadata).filter(([name]) => /^k\d$/.test(name)).map(([, value]) => value);
  return { id: snapshot.id, at: snapshot.metadata.at || snapshot.createdAt, parts, sha256: snapshot.metadata.sha256!, idc: snapshot.idc, status: snapshot.status, wraps };
}

/** The one line a restore logs, to measure how much of the home came back. */
export function restoreSummary(dataDir: string, backupAt: string, at: number): string {
  const sessions = readJson<{ sessions?: Array<{ expiresAt?: unknown }> }>(join(dataDir, SESSIONS_FILE))?.sessions ?? [];
  const kept = sessions.filter((session) => typeof session.expiresAt === "number" && session.expiresAt > at).length;
  const minutes = Math.floor((at - Date.parse(backupAt)) / 60_000);
  const age = Number.isFinite(minutes) ? `${Math.max(0, minutes)} min old` : "of unknown age";
  const missing = CORE_FILES.filter((name) => !existsSync(join(dataDir, name)));
  return `home backup: restored the backup from ${backupAt}, ${age}; sessions: ${kept} kept, ${sessions.length - kept} dropped; missing: ${missing.join(", ") || "none"}`;
}

/** When an engine's sign-in file under `root` last changed, or 0. */
export function loginChangedAt(root: string): number {
  let latest = 0;
  for (const folder of ENGINE_FOLDERS) {
    for (const file of folder.shared) {
      try {
        latest = Math.max(latest, statSync(join(root, folder.home, file)).mtimeMs);
      } catch {
        // that engine is not signed in here
      }
    }
  }
  return latest;
}

export function createHomeBackup(options: HomeBackupOptions) {
  const { root, stateDir, log } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const checkEveryMs = options.checkEveryMs ?? 30_000;
  const quietMs = options.quietMs ?? 30_000;
  const minIntervalMs = options.minIntervalMs ?? 5 * 60_000;
  const restoreForMs = options.restoreForMs ?? 10 * 60_000;
  const stateFile = join(stateDir, STATE_FILE);
  const pinnedFile = join(stateDir, PINNED_FILE);
  const secretFile = join(stateDir, SECRET_FILE);
  const ignore = [relative(root, stateFile), relative(root, pinnedFile), relative(root, secretFile)];

  /** Every GMI key a backup should open with: the one this FluffyBot runs on first, then the others it has seen. */
  const gmiKeys = (): string[] => {
    const all = [options.key(), ...(options.knownKeys?.() ?? [])].map((key) => key.trim()).filter(Boolean);
    return [...new Set(all)].slice(0, MAX_WRAPS);
  };

  /** This home's backup secret, made once; it travels inside the home, so a restored FluffyBot keeps using it. */
  const backupSecret = (): string => {
    try {
      const saved = readFileSync(secretFile, "utf8").trim();
      if (saved.length >= 32) return saved;
    } catch {
      // made below
    }
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const secret = randomBytes(32).toString("base64url");
    writeFileSync(secretFile, `${secret}\n`, { mode: 0o600 });
    return secret;
  };
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;
  let generation = 0;
  let unsaved: { fingerprint: string; since: number; changedAt: number } | null = null;
  let sweptAt = -Infinity;
  let failedAt = -Infinity;

  const client = () => {
    const key = options.key().trim();
    if (!key) throw new Error("this FluffyBot has no GMI key yet");
    return { key, api: options.client(key) };
  };

  async function backups(api: BackupClient): Promise<HomeBackupSnapshot[]> {
    const found: HomeBackupSnapshot[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const listed = await api.listSnapshots({ page, pageSize: 100 });
      for (const item of listed.items) {
        const backup = backupOf(item);
        if (backup) found.push(backup);
      }
      if (!listed.items.length || page * listed.page_size >= listed.total) break;
    }
    return found.sort((a, b) => b.at.localeCompare(a.at));
  }

  async function waitRunning(api: BackupClient, id: string): Promise<void> {
    const deadline = now() + 3 * 60_000;
    while (now() < deadline) {
      const sandbox = await api.getSandbox(id);
      if (sandbox.status === "running") return;
      if (["failed", "deleted", "error"].includes(sandbox.status ?? "")) throw new Error(`the backup sandbox ${sandbox.status}`);
      await sleep(2_000);
    }
    throw new Error("the backup sandbox did not start within 3 minutes");
  }

  /**
   * The Template backup sandboxes launch from: the configured one, else one under an earlier name, so a renamed
   * Template that is missing or still building does not hold up a restore. When the account has none at all, it is
   * registered and used once GMI has built it.
   */
  async function computerTemplate(api: BackupClient): Promise<AgentboxAgent> {
    let unready: unknown = null;
    for (const name of [options.template, ...LEGACY_SANDBOX_TEMPLATES.filter((legacy) => legacy !== options.template)]) {
      try {
        return await api.getAgent(name, options.idc);
      } catch (error) {
        if (!(error instanceof AgentboxError) || (error.status !== 404 && error.status !== 409)) throw error;
        if (error.status === 409) unready ??= error;
      }
    }
    if (unready) throw unready;
    if (!options.templateSpec) throw new AgentboxError(404, `Agentbox template ${options.template} not found`, "not_found");
    await api.ensureTemplate(options.templateSpec);
    throw new Error(`registered the computer Template ${options.templateSpec.name}; GMI is building it`);
  }

  async function launch(api: BackupClient, from: { snapshotId: string; idc: string | null } | null): Promise<string> {
    const template = await computerTemplate(api);
    const idc = from?.idc || options.idc || template.idc || undefined;
    const { taskId } = await api.launch(template.id, {
      ...(from ? { snapshotId: from.snapshotId } : { templateId: template.id }),
      ...(idc ? { idcName: idc } : {}),
      timeoutSeconds: 30 * 60,
      autoPause: false,
      metadata: { [ROLE]: "1" },
      idempotencyKey: `fluffybot-home-backup-${randomBytes(12).toString("hex")}`,
    });
    return taskId;
  }

  async function discard(api: BackupClient, sandboxId: string): Promise<void> {
    await api.deleteSandbox(sandboxId).catch((error: unknown) => log(`home backup: could not delete sandbox ${sandboxId}: ${message(error)}`));
  }

  /** Backup sandboxes a stopped or crashed FluffyBot left behind keep billing; this one never needs them again. */
  async function sweepSandboxes(api: BackupClient, keep: string | null): Promise<void> {
    const swept = new Set<string>();
    for (const role of ROLES) {
      const listed = await api.listSandboxes({ metadata: { [role]: "1" }, pageSize: 100 });
      for (const item of listed.items) {
        if (item.id === keep || item.status === "deleted" || swept.has(item.id)) continue;
        swept.add(item.id);
        await discard(api, item.id);
      }
    }
  }

  async function prune(api: BackupClient, newest: string): Promise<void> {
    const pinned = readJson<{ id?: string }>(pinnedFile)?.id;
    const all = await backups(api);
    const ready = all.filter((backup) => backup.status === "ready");
    const keep = new Set([newest, ...ready.slice(0, KEEP).map((backup) => backup.id), ...(pinned ? [pinned] : [])]);
    for (const backup of all) {
      if (keep.has(backup.id) || backup.status === "creating") continue;
      await api.deleteSnapshot(backup.id).catch((error: unknown) => log(`home backup: could not delete old backup ${backup.id}: ${message(error)}`));
    }
  }

  /** `prelaunched`: a backup sandbox already starting, launched with `api`; this backup uses it or deletes it. */
  async function backupNow(prelaunched?: { api: BackupClient; sandbox: Promise<string> }): Promise<"saved" | "unchanged"> {
    let sandboxId: string | null = null;
    try {
      return await packAndSave(prelaunched, (id) => { sandboxId = id; });
    } finally {
      if (prelaunched && !sandboxId) {
        const unused = await prelaunched.sandbox.catch(() => null);
        if (unused) await discard(prelaunched.api, unused);
      }
    }
  }

  async function packAndSave(prelaunched: { api: BackupClient; sandbox: Promise<string> } | undefined, claim: (sandboxId: string) => void): Promise<"saved" | "unchanged"> {
    const fingerprint = homeFingerprint(root, ignore);
    if (readJson<{ fingerprint?: string }>(stateFile)?.fingerprint === fingerprint) return "unchanged";
    const api = prelaunched?.api ?? client().api;
    const work = mkdtempSync(join(tmpdir(), "fluffybot-backup-"));
    let sandboxId: string | null = null;
    try {
      const packed = join(work, "home.bin");
      const secret = backupSecret();
      const { bytes, sha256 } = await packHome(root, secret, packed, work);
      const wraps = Object.fromEntries(gmiKeys().map((gmiKey, index) => [`k${index}`, wrapSecret(secret, gmiKey)]));
      const parts = Math.max(1, Math.ceil(bytes / BACKUP_PART_BYTES));
      sandboxId = await (prelaunched?.sandbox ?? launch(api, null));
      claim(sandboxId);
      await waitRunning(api, sandboxId);
      const made = await api.execute(sandboxId, `mkdir -p ${SANDBOX_DIR} && chmod 700 ${SANDBOX_DIR}`);
      if (made.accepted || made.execution.exit_code !== 0) throw new Error("could not prepare the backup sandbox");
      const fd = openSync(packed, "r");
      try {
        for (let part = 0; part < parts; part += 1) {
          const chunk = Buffer.alloc(Math.min(BACKUP_PART_BYTES, bytes - part * BACKUP_PART_BYTES));
          readSync(fd, chunk, 0, chunk.length, part * BACKUP_PART_BYTES);
          await api.uploadFile(sandboxId, `${SANDBOX_DIR}/part-${part}`, chunk);
        }
      } finally {
        closeSync(fd);
      }
      const at = new Date(now()).toISOString();
      const snapshot = await api.createSnapshot(sandboxId, { [ROLE]: "1", at, parts: String(parts), sha256, bytes: String(bytes), ...wraps },
        `fluffybot-home-backup-${sha256.slice(0, 40)}`);
      const deadline = now() + 10 * 60_000;
      let status = snapshot.status;
      while (status !== "ready") {
        if (status === "error" || now() > deadline) throw new Error(`GMI did not finish the backup snapshot (${status || "no status"})`);
        await sleep(3_000);
        status = (await api.getSnapshot(snapshot.id)).status;
      }
      writeFileSync(stateFile, `${JSON.stringify({ fingerprint, snapshot: snapshot.id, at, bytes })}\n`, { mode: 0o600 });
      log(`home backup: saved ${Math.max(1, Math.round(bytes / 1024))} KB as snapshot ${snapshot.id}`);
      await discard(api, sandboxId);
      sandboxId = null;
      await prune(api, snapshot.id);
      return "saved";
    } finally {
      if (sandboxId) await discard(api, sandboxId);
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** The secret that opens `backup`: unsealed with one of this FluffyBot's GMI keys, or the key itself for the first format. */
  function secretFor(backup: HomeBackupSnapshot): string {
    const keys = gmiKeys();
    if (!backup.wraps.length) return keys[0] ?? "";
    for (const wrap of backup.wraps) {
      for (const gmiKey of keys) {
        const secret = unwrapSecret(wrap, gmiKey);
        if (secret) return secret;
      }
    }
    throw new Error("the backup was made by a FluffyBot that never saw this GMI key");
  }

  async function restoreFrom(api: BackupClient, backup: HomeBackupSnapshot): Promise<void> {
    const secret = secretFor(backup);
    const work = mkdtempSync(join(tmpdir(), "fluffybot-restore-"));
    let sandboxId: string | null = null;
    try {
      sandboxId = await launch(api, { snapshotId: backup.id, idc: backup.idc });
      await waitRunning(api, sandboxId);
      const packed = join(work, "home.bin");
      const sink = createWriteStream(packed, { mode: 0o600 });
      for (let part = 0; part < backup.parts; part += 1) {
        const bytes = await api.downloadFile(sandboxId, `${SANDBOX_DIR}/part-${part}`, { maxBytes: BACKUP_PART_BYTES });
        if (!sink.write(bytes)) await new Promise((resolve) => sink.once("drain", resolve));
      }
      await new Promise<void>((resolve, reject) => sink.end((error?: Error | null) => (error ? reject(error) : resolve())));
      if ((await fileSha256(packed)) !== backup.sha256) throw new Error("the backup arrived damaged");
      await unpackHome(packed, root, secret, stateDir);
      rmSync(join(dirname(stateDir), SESSIONS_MARKER), { force: true });
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(stateFile, `${JSON.stringify({ restoredFrom: backup.id, backupAt: backup.at, at: new Date(now()).toISOString() })}\n`, { mode: 0o600 });
    } finally {
      if (sandboxId) await discard(api, sandboxId);
      rmSync(work, { recursive: true, force: true });
    }
  }

  /**
   * For a FluffyBot whose home is empty: puts back the newest backup. When backups exist but none can be read in time,
   * it starts without them and pins the newest, so the backups made from the empty home never prune it away.
   */
  async function restoreIfEmpty(): Promise<"restored" | "none" | "failed" | "not-empty"> {
    if (!homeIsEmpty(stateDir)) return "not-empty";
    const deadline = now() + restoreForMs;
    let newest: HomeBackupSnapshot | null = null;
    let lastError = "";
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { api } = client();
        const ready = (await backups(api)).filter((backup) => backup.status === "ready");
        if (!ready.length) return "none";
        newest = ready[0]!;
        log(`home backup: this FluffyBot started empty; restoring the backup from ${newest.at}`);
        await restoreFrom(api, newest);
        log(restoreSummary(dirname(stateDir), newest.at, now()));
        return "restored";
      } catch (error) {
        lastError = message(error);
        log(`home backup: restore attempt ${attempt} failed: ${lastError}`);
      }
      if (now() >= deadline) break;
      await sleep(Math.min(30_000, 5_000 * attempt));
    }
    if (newest) {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(pinnedFile, `${JSON.stringify({ id: newest.id, at: newest.at, error: lastError })}\n`, { mode: 0o600 });
      log(`home backup: starting without the backup from ${newest.at}; it stays kept (${PINNED_FILE})`);
    }
    return "failed";
  }

  function due(change: { since: number; changedAt: number }): boolean {
    const saved = Date.parse(readJson<{ at?: string }>(stateFile)?.at ?? "");
    const last = Math.max(Number.isNaN(saved) ? -Infinity : saved, failedAt);
    if (last === -Infinity) return true;
    // An engine renews its login by replacing the old one, so a backup older than the renewal restores a dead login.
    if (loginChangedAt(root) > last) return true;
    if (now() - last < minIntervalMs) return false;
    return now() - change.changedAt >= quietMs || now() - change.since >= minIntervalMs;
  }

  function track(work: () => Promise<unknown>): void {
    running = Promise.resolve()
      .then(work)
      .then(() => undefined)
      .catch((error: unknown) => log(`home backup: ${message(error)}`))
      .finally(() => { running = null; });
  }

  function tick(mine: number): void {
    if (mine !== generation || running) return;
    const fingerprint = homeFingerprint(root, ignore);
    if (readJson<{ fingerprint?: string }>(stateFile)?.fingerprint === fingerprint) {
      unsaved = null;
      if (now() - sweptAt < SWEEP_EVERY_MS) return;
      sweptAt = now();
      return track(() => sweepSandboxes(client().api, null));
    }
    if (unsaved?.fingerprint !== fingerprint) unsaved = { fingerprint, since: unsaved?.since ?? now(), changedAt: now() };
    if (!due(unsaved)) return;
    unsaved = null;
    track(() => backupNow().catch((error: unknown) => {
      failedAt = now();
      throw error;
    }));
  }

  /** Stops the checks; says whether they were running. */
  function halt(): boolean {
    const active = timer !== null;
    generation += 1;
    if (timer) clearInterval(timer);
    timer = null;
    unsaved = null;
    return active;
  }

  return {
    restoreIfEmpty,
    backupNow,
    /** Backs the home up whenever it changed, while the FluffyBot's writers run. */
    start(): void {
      const mine = ++generation;
      if (timer) clearInterval(timer);
      timer = setInterval(() => tick(mine), checkEveryMs);
      timer.unref();
    },
    async stop(): Promise<void> {
      halt();
    },
    /**
     * For a FluffyBot that is stopping: stops the writers and, while they save, starts a backup sandbox, then backs up
     * the home they left. Off when backups are not running, as on a home handed over to a newer FluffyBot.
     */
    async finalBackup(stopWriters: () => Promise<void>): Promise<"saved" | "unchanged" | "failed" | "off"> {
      if (!halt()) {
        await stopWriters();
        return "off";
      }
      let prelaunched: { api: BackupClient; sandbox: Promise<string> } | undefined;
      try {
        const { api } = client();
        const sandbox = launch(api, null);
        sandbox.catch(() => undefined);
        prelaunched = { api, sandbox };
      } catch {
        // backupNow below fails the same way and says why
      }
      await stopWriters();
      await running;
      try {
        return await backupNow(prelaunched);
      } catch (error) {
        log(`home backup: the last backup before stopping failed: ${message(error)}`);
        return "failed";
      }
    },
    /** Finishes a backup that is under way. */
    settled(): Promise<void> {
      return running ?? Promise.resolve();
    },
  };
}

export type HomeBackup = ReturnType<typeof createHomeBackup>;

function message(error: unknown): string {
  if (error instanceof AgentboxError) return `${error.message} (${error.status})`;
  return error instanceof Error ? error.message : String(error);
}

/** On for a FluffyBot whose cloud computers run on GMI's Sandbox API v2, unless FLUFFYBOT_HOME_BACKUP=0. */
export function homeBackupFromEnv(env: NodeJS.ProcessEnv, base: Pick<HomeBackupOptions, "root" | "stateDir" | "key" | "knownKeys" | "log">): HomeBackup | null {
  if (env.FLUFFYBOT_HOME_BACKUP?.trim() === "0") return null;
  const template = env.FLUFFYBOT_AGENTBOX_AGENT?.trim();
  if (!template || (env.GMI_AGENTBOX_API_VERSION?.trim() || "v2").toLowerCase() !== "v2") return null;
  const baseUrl = env.GMI_AGENTBOX_BASE_URL?.trim() || undefined;
  const templateSpec = templateSpecFromEnv(env, template);
  return createHomeBackup({
    ...base,
    template,
    ...(templateSpec ? { templateSpec } : {}),
    ...(env.FLUFFYBOT_AGENTBOX_IDC?.trim() ? { idc: env.FLUFFYBOT_AGENTBOX_IDC.trim() } : {}),
    client: (apiKey) => new AgentboxV2Client({ apiKey, ...(baseUrl ? { baseUrl } : {}), defaultTimeoutSeconds: 30 * 60 }),
  });
}

export const HOME_BACKUP_FILES = { state: STATE_FILE, pinned: PINNED_FILE };
