// Bots as their own user (BoxKind `user`): where bubblewrap is refused, the root helper starts each bot
// spawn as the bots' user, and this side decides what that user may reach by file ownership alone.
//
// Security, the model the root entrypoint sets up:
//   - the server runs with umask 007 and the bots' user is not in the server's group, so nothing the server writes is
//     readable by a bot unless it sits in a folder of the bots' group (set-group-ID, so new files join it);
//   - the server's HOME is not such a folder: the server runs engines, npm and git there as itself, so a file a bot could
//     write there (a hook in ~/.claude/settings.json, ~/.npmrc, ~/.gitconfig) would run as the server. The bots' group
//     may only pass through it; bots get a HOME of their own (bot-homes/ in the data folder), and the engines' sign-ins
//     are lent to them read-only, for the bots' user itself to copy in (SIGN_IN_COPY) and never back;
//   - the data folder is not either: the bots' group may pass through it and nothing more, so config.json, messages.db
//     and the server's sockets stay unreadable; workspaces/, task-workspaces/ and bot-homes/ inside it are the bots';
//   - the engines FluffyBot installs are the bots' group's read-only (sealEngineCode), so a bot cannot change code the
//     server also runs;
//   - what one spawn is lent (its permission socket, a file its command line names, its bot's SOUL.md) is given to the
//     bots' group before the spawn (grantToBots, only what lendable allows), as the bubblewrap plan would bind it, and
//     stays readable afterwards, until the entrypoint resets the data folder at the next start.
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, lchownSync, lstatSync, chmodSync, mkdirSync, openSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

import { homedSpawn, type HomedSpawn } from "../engine-homes/layout.ts";
import { resolveProxy } from "../proxy-paths.ts";
import { brokerSpawnEnv, type ProcessBroker } from "./broker-env.ts";
import type { WrappedSpawn } from "./box.ts";
import { boxEnvironment } from "./env.ts";
import { planBox, taskWorkspaceIds, under, type BoxPlan, type BoxRequest } from "./plan.ts";
import { BOX_ORDER_ENV, type ClientOrder } from "./user-client.ts";

export const USER_CLIENT_SCRIPT = resolveProxy("bot-box/user-client");

export interface UserSetup {
  socket: string;
  /** The bots' group: what the server gives a path so the bots' user may reach it. */
  gid: number;
  /** The server's own uid: only its files are given away. */
  uid: number;
  dataDir: string;
  home: string;
  codeRoots: readonly string[];
  engineRoots: readonly string[];
  denyEnv: ReadonlySet<string>;
  broker: ProcessBroker | null;
  /** Where order files are written, readable by the server's user only. */
  orders: string;
  node?: string;
  clientScript?: string;
}

const SYSTEM = ["/usr", "/etc", "/opt", "/var/lib", "/proc", "/dev", "/sys"];

/** Whether `path` names itself, with no link in any part of it: what a bot could swap in for a folder it may write. */
function linkFree(path: string): boolean {
  try { return realpathSync.native(path) === resolve(path); } catch { return false; }
}

/** Opens without following a link, so a path swapped for a link while it is changed changes nothing else. */
function openNoFollow(path: string): number | null {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
}

/** Security: what the descriptor really opened is `path` itself, not a file a link in a folder above led to. */
function opened(fd: number, path: string): boolean {
  try { return readlinkSync(`/proc/self/fd/${fd}`) === resolve(path); } catch { return false; }
}

/** Sets group and mode on `path`, the server's own file; a socket (which cannot be opened) by name, never through a link. */
function setGroupMode(path: string, gid: number, mode: (stats: Stats) => number, uid: number): void {
  const fd = openNoFollow(path);
  if (fd !== null) {
    try {
      if (!opened(fd, path)) return;
      const stats = fstatSync(fd);
      if (stats.uid !== uid) return;
      if (stats.gid !== gid) fchownSync(fd, -1, gid);
      const next = mode(stats);
      if ((stats.mode & 0o7777) !== next) fchmodSync(fd, next);
    } finally {
      closeSync(fd);
    }
    return;
  }
  let stats: Stats;
  try { stats = lstatSync(path); } catch { return; }
  if (!stats.isSocket() || stats.uid !== uid || !linkFree(dirname(path))) return;
  lchownSync(path, -1, gid);
  chmodSync(path, mode(stats));
}

/** Security: a folder the bots' group may write is sticky, so a bot cannot rename or remove what the server made in it
 * (and swap in a link the server would then write through). */
function sticky(mode: number): number {
  return mode & 0o020 ? mode | 0o1000 : mode;
}

/** Lets the bots' group pass through each folder above `path` that the server owns, without listing it. */
function openAncestors(path: string, gid: number, uid: number): void {
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    let stats: Stats;
    try { stats = lstatSync(dir); } catch { return; }
    if (!stats.isDirectory() || stats.uid !== uid) return;
    setGroupMode(dir, gid, (current) => sticky((current.gid === gid ? current.mode & 0o7777 : current.mode & 0o7707) | 0o010), uid);
  }
}

export type Access = "rw" | "ro";

/** Gives the bots' group `access` to the server's own `path` (a folder: to enter it, and with `rw` to add files that
 * join the group; `ro` takes the group's write away), and lets it pass through the folders above. Security: a path with
 * a link anywhere in it is left alone, so a lendable name cannot lead to a file that is not, and so are missing paths
 * and others' files. */
export function grantToBots(path: string, access: Access, ids: { uid: number; gid: number }): void {
  let stats: Stats;
  try { stats = lstatSync(path); } catch { return; }
  if (stats.isSymbolicLink() || stats.uid !== ids.uid || !linkFree(path)) return;
  const bits = (access === "rw" ? 0o060 : 0o040) | (stats.isDirectory() ? 0o010 | (access === "rw" ? 0o2000 : 0) : 0);
  const kept = access === "rw" ? 0o7777 : 0o5757;
  setGroupMode(path, ids.gid, (current) => current.isDirectory() ? sticky((current.mode & kept) | bits) : (current.mode & kept) | bits, ids.uid);
  openAncestors(path, ids.gid, ids.uid);
}

/** Folders of the data folder a turn's files may be lent from. */
const LENDABLE_IN_DATA = ["workspaces", "task-workspaces", "tmp", "hook-tokens"];

/** Security: whether `path` may ever be given to the bots' group. Inside the data folder only the turn folders above,
 * a bot's SOUL.md and the permission sockets qualify, so no command line, setting or lent path can give away
 * config.json, messages.db, sign-in tokens or the server's own state, which grants would leave readable for good. */
export function lendable(path: string, dataDir: string): boolean {
  const full = resolve(path), data = resolve(dataDir);
  if (under(data, full)) return false;
  if (!under(full, data)) return true;
  const parts = full.slice(data.length + 1).split("/");
  if (parts.length === 1) return /^perm-[\w-]{1,64}\.sock$/.test(parts[0]!);
  if (parts[0] === "bots") return parts.length === 3 && parts[2] === "SOUL.md";
  return LENDABLE_IN_DATA.includes(parts[0]!) && parts.length >= 2;
}

/** What a spawn is lent besides the shared folders: the plan's read-write and read-only lines, less the system, the
 * code, the engines (sealed at boot and after each install), HOME and the data folder themselves and the folders above
 * them, which keep their own modes, and anything not lendable. Security: nothing in the server's HOME outside the data
 * folder is ever lent writable, whatever a setting or the plan names: the server runs its own engines, npm and git there. */
export function lentPaths(plan: BoxPlan, setup: Pick<UserSetup, "dataDir" | "home" | "codeRoots" | "engineRoots">): Array<{ path: string; access: Access }> {
  const dataDir = resolve(setup.dataDir), home = resolve(setup.home);
  const fixed = [...SYSTEM, ...setup.codeRoots.map((root) => resolve(root)), ...setup.engineRoots.map((root) => resolve(root))];
  const keep = (path: string) => !fixed.some((root) => under(path, root)) && !under(home, path) && lendable(path, dataDir);
  const writable = (path: string) => keep(path) && (under(path, dataDir) || !under(path, home));
  const lent: Array<{ path: string; access: Access }> = [];
  for (const path of plan.writable) if (writable(path)) lent.push({ path, access: "rw" });
  for (const mount of plan.mounts) {
    if (mount.kind === "ro" && keep(mount.source) && !lent.some((known) => known.path === mount.source)) lent.push({ path: mount.source, access: "ro" });
  }
  return lent;
}

/** Where the bots' HOMEs are, in the data folder: one per Team Cloud audience home (its name), else `own`. */
export const BOT_HOMES_DIR = "bot-homes";

export function botHomeFor(dataDir: string, audienceHome?: string): string {
  return join(resolve(dataDir), BOT_HOMES_DIR, audienceHome ? basename(audienceHome) : "own");
}

/** Run as the bots' user before its engine: each "source target" pair copies a lent sign-in into the bot's HOME when it
 * is newer there than the bot's copy, and removes the copy once the sign-in is gone; an empty source makes the folder.
 * Security: the server never writes in a bot's HOME, so no link a bot leaves there can turn a write of the server's
 * elsewhere, and nothing a bot writes there is ever copied back. Paths are arguments, never part of the script. */
export const SIGN_IN_COPY = [
  'while [ "$#" -gt 0 ] && [ "$1" != -- ]; do',
  '  if [ -z "$1" ]; then /bin/mkdir -p -- "$2"',
  '  elif [ -e "$1" ]; then /bin/mkdir -p -- "${2%/*}" && /bin/cp --preserve=timestamps -u -- "$1" "$2"',
  '  else /bin/rm -f -- "$2"; fi',
  "  shift 2",
  "done",
  "shift",
  'exec "$@"',
].join("\n");

/** The argv that copies `homed`'s sign-ins in (SIGN_IN_COPY), then runs `argv`; `argv` itself when there is nothing to do. */
export function withSignIns(homed: Pick<HomedSpawn, "folders" | "shared">, lent: (source: string) => boolean, argv: readonly string[]): string[] {
  const pairs: string[] = [];
  for (const folder of homed.folders) pairs.push("", folder);
  for (const file of homed.shared) if (lent(file.source)) pairs.push(file.source, file.target);
  return pairs.length ? ["/bin/sh", "-c", SIGN_IN_COPY, "fluffybot-sign-ins", ...pairs, "--", ...argv] : [...argv];
}

/** Makes engine code the server installed readable and runnable by the bots' group and writable by nobody but the server,
 * and removes anything in it the server does not own (a file a bot slipped in while an install ran). */
export function sealEngineCode(root: string, ids: { uid: number; gid: number }): { sealed: number; removed: string[] } {
  const removed: string[] = [];
  let sealed = 0;
  const visit = (path: string) => {
    let stats: Stats;
    try { stats = lstatSync(path); } catch { return; }
    if (stats.uid !== ids.uid) {
      rmSync(path, { recursive: true, force: true });
      removed.push(path);
      return;
    }
    if (stats.isSymbolicLink()) {
      if (stats.gid !== ids.gid) lchownSync(path, -1, ids.gid);
      return;
    }
    const runnable = stats.isDirectory() || (stats.mode & 0o100) !== 0;
    setGroupMode(path, ids.gid, (current) => (current.mode & 0o705) | 0o040 | (runnable ? 0o010 : 0), ids.uid);
    sealed += 1;
    if (stats.isDirectory()) for (const name of readdirSync(path)) visit(join(path, name));
  };
  let top: Stats;
  try { top = lstatSync(root); } catch { return { sealed, removed }; }
  if (!top.isDirectory() || top.uid !== ids.uid) return { sealed, removed };
  visit(root);
  openAncestors(root, ids.gid, ids.uid);
  return { sealed, removed };
}

/** Wraps bot spawns for the helper: the command becomes the client (user-client.ts) reading an order file. */
export class UserRunner {
  private readonly setup: UserSetup;
  private readonly lent = new Map<string, readonly string[]>();

  constructor(setup: UserSetup) {
    this.setup = setup;
    mkdirSync(setup.orders, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(setup.orders)) rmSync(join(setup.orders, name), { force: true });
    const homes = join(resolve(setup.dataDir), BOT_HOMES_DIR);
    mkdirSync(homes, { recursive: true, mode: 0o700 });
    setGroupMode(homes, setup.gid, () => 0o710, setup.uid);
  }

  lend(botId: string, threadId: string, rw: readonly string[]): void {
    if (rw.length) this.lent.set(`${botId}/${threadId}`, [...rw]); else this.lent.delete(`${botId}/${threadId}`);
  }

  /** The bots' HOME for a spawn: the bots' group's (set-group-ID), in a folder only the server may change. */
  private botHome(audienceHome?: string): string {
    const home = botHomeFor(this.setup.dataDir, audienceHome);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    setGroupMode(home, this.setup.gid, () => 0o3770, this.setup.uid);
    return home;
  }

  /** The asked working folder, or the bot's HOME for none, the server's HOME or code, or anything else of the HOME's. */
  private workingFolder(asked: string | undefined, home: string): string {
    if (!asked) return home;
    const cwd = resolve(asked), dataDir = resolve(this.setup.dataDir), serverHome = resolve(this.setup.home);
    if (cwd === serverHome || (under(cwd, serverHome) && !under(cwd, dataDir))) return home;
    if ([...SYSTEM, ...this.setup.codeRoots.map((root) => resolve(root))].some((root) => under(cwd, root))) return home;
    return cwd;
  }

  /** Lets the bots read `path`, a file the server rewrites while an engine runs, when it may be lent at all. */
  shareReadOnly(path: string): void {
    if (lendable(path, this.setup.dataDir)) grantToBots(path, "ro", { uid: this.setup.uid, gid: this.setup.gid });
  }

  wrap(given: BoxRequest): WrappedSpawn {
    const setup = this.setup;
    const dataDir = resolve(setup.dataDir), serverHome = resolve(setup.home);
    const ids = given.cwd ? taskWorkspaceIds(given.cwd, dataDir) : null;
    const lent = ids ? this.lent.get(`${ids.botId}/${ids.threadId}`) ?? [] : [];
    const { home: audienceHome, shared: _teamSignIns, ...asked } = given;
    const home = this.botHome(audienceHome);
    const homed = homedSpawn({ ...asked.env, HOME: serverHome }, { dataDir, serverHome, home });
    const cwd = this.workingFolder(asked.cwd, home);
    const request: BoxRequest = { ...asked, cwd, env: homed.env, net: "shared", ...(lent.length ? { rw: [...(asked.rw ?? []), ...lent] } : {}) };
    const plan = planBox({ dataDir, home, codeRoots: setup.codeRoots, engineRoots: setup.engineRoots, bridges: [] }, request);
    const owner = { uid: setup.uid, gid: setup.gid };
    const signedIn = (source: string) => lendable(source, dataDir) && !under(source, home);
    for (const file of homed.shared) if (signedIn(file.source)) grantToBots(file.source, "ro", owner);
    for (const { path, access } of lentPaths(plan, setup)) grantToBots(path, access, owner);
    const env = boxEnvironment(request.env, setup.denyEnv, new Set(request.allowEnv ?? []));
    const brokered = setup.broker
      ? brokerSpawnEnv(setup.broker, env, { botId: plan.botId, threadId: ids?.threadId ?? null })
      : { env, token: null, release: () => {}, unbrokered: [] };
    const vouched = (request.allowEnv ?? []).filter((name) => /(?:KEY|TOKEN|SECRET)$/.test(name) && brokered.env[name] !== undefined && brokered.env[name] === request.env[name]);
    const argv = withSignIns(homed, signedIn, [request.command, ...request.args]);
    const order: ClientOrder = { socket: setup.socket, argv, cwd, env: brokered.env };
    const file = join(setup.orders, `${randomBytes(12).toString("hex")}.json`);
    writeFileSync(file, JSON.stringify(order), { mode: 0o600, flag: "wx" });
    return {
      command: setup.node ?? process.execPath, args: [setup.clientScript ?? USER_CLIENT_SCRIPT], env: { [BOX_ORDER_ENV]: file },
      plan, token: brokered.token, release: brokered.release, unbrokered: [...new Set([...brokered.unbrokered, ...vouched])], extraFds: [],
    };
  }
}
