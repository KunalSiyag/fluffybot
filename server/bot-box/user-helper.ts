// The bot box's root helper, for hosts that refuse bubblewrap (a container that blocks user namespaces): starts a bot's
// engine as the bots' own user, which cannot read the server's files, and relays its stdio, signals and exit over the
// connection that asked for it.
//
// Security: this is the only FluffyBot code that runs as root. It imports nothing but Node's own modules, so the image
// keeps this one file root's alone. It listens on a unix socket in a root-owned folder, made 0600 and given to the
// server's user before anyone else can reach it, so only that user (and root) can connect. It does one thing, spawn as
// the bots' user and group with no other groups, never as root or as the server's user, with an argv (never a shell
// string), a working folder that resolves inside the allowed roots, and an environment of plain names without the
// loader's hooks.
//   node user-helper.mjs --socket=/run/fluffybot-box/helper.sock --server-uid=1001 --bot-uid=1002 --bot-gid=1002 --root=/data
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, chownSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { isAbsolute, join, relative } from "node:path";

/** Frame types on the wire: one byte of type, four of big-endian length, then the payload. */
export const FRAME = { order: 1, stdin: 2, stdinEnd: 3, signal: 4, stdout: 18, stderr: 19, exit: 20, refused: 21 } as const;
export const MAX_FRAME = 8 * 1024 * 1024;
const MAX_ARGS = 4096;
const MAX_ENV = 2048;

export function frame(type: number, payload: Buffer | string = Buffer.alloc(0)): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload) : payload;
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}

export class FrameReader {
  private buffered: Buffer = Buffer.alloc(0);
  private readonly onFrame: (type: number, payload: Buffer) => void;

  constructor(onFrame: (type: number, payload: Buffer) => void) { this.onFrame = onFrame; }

  /** Throws on a frame over MAX_FRAME; the caller drops the connection. */
  push(chunk: Buffer): void {
    this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk;
    while (this.buffered.length >= 5) {
      const length = this.buffered.readUInt32BE(1);
      if (length > MAX_FRAME) throw new Error("frame too large");
      if (this.buffered.length < 5 + length) return;
      const type = this.buffered[0]!;
      const payload = this.buffered.subarray(5, 5 + length);
      this.buffered = this.buffered.subarray(5 + length);
      this.onFrame(type, payload);
    }
  }
}

export interface SpawnOrder { argv: string[]; cwd: string; env: Record<string, string> }

export type Refusal = "malformed" | "bad-argv" | "bad-cwd" | "cwd-outside-roots" | "bad-env" | "env-refused";

export interface HelperPolicy {
  botUid: number;
  botGid: number;
  /** Real paths a working folder must resolve inside. */
  roots: readonly string[];
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Read by the dynamic loader or libc before any code of the command runs. */
const LOADER_ENV = /^(?:LD_|GCONV_PATH$|GLIBC_TUNABLES$|MALLOC_|HOSTALIASES$|RESOLV_HOST_CONF$|LOCALDOMAIN$|NLSPATH$)/;
export const ALLOWED_SIGNALS: ReadonlySet<string> = new Set(["SIGTERM", "SIGINT", "SIGHUP", "SIGKILL"]);

const inside = (child: string, parent: string) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};
const plainString = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");

/** The order to run, or why not. The working folder comes back as its real path, so a link cannot move it later. */
export function checkOrder(raw: unknown, policy: HelperPolicy, real: (path: string) => string = realpathSync, isDir: (path: string) => boolean = (path) => statSync(path).isDirectory()): { ok: true; order: SpawnOrder } | { ok: false; refusal: Refusal } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, refusal: "malformed" };
  const keys = Object.keys(raw).sort();
  if (keys.join(",") !== "argv,cwd,env") return { ok: false, refusal: "malformed" };
  const { argv, cwd, env } = raw as Record<string, unknown>;
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > MAX_ARGS || !argv.every(plainString) || !argv[0]) return { ok: false, refusal: "bad-argv" };
  if (!plainString(cwd) || !isAbsolute(cwd)) return { ok: false, refusal: "bad-cwd" };
  let folder: string;
  try {
    folder = real(cwd);
    if (!isDir(folder)) return { ok: false, refusal: "bad-cwd" };
  } catch {
    return { ok: false, refusal: "bad-cwd" };
  }
  if (!policy.roots.some((root) => inside(folder, root))) return { ok: false, refusal: "cwd-outside-roots" };
  if (!env || typeof env !== "object" || Array.isArray(env)) return { ok: false, refusal: "bad-env" };
  const entries = Object.entries(env);
  if (entries.length > MAX_ENV) return { ok: false, refusal: "bad-env" };
  for (const [name, value] of entries) {
    if (!ENV_NAME.test(name) || !plainString(value)) return { ok: false, refusal: "bad-env" };
    if (LOADER_ENV.test(name)) return { ok: false, refusal: "env-refused" };
  }
  return { ok: true, order: { argv: [...argv], cwd: folder, env: Object.fromEntries(entries) as Record<string, string> } };
}

export interface HelperOptions extends HelperPolicy {
  socketPath: string;
  serverUid: number;
  serverGid?: number;
  log?: (line: string) => void;
}

/** Refuses a setup that would let the helper start anything as root or as the server. */
export function checkHelperOptions(options: HelperOptions): string | null {
  const ids = [options.serverUid, options.botUid, options.botGid];
  if (!ids.every((id) => Number.isInteger(id) && id > 0)) return "uids and gids must be positive integers (never root)";
  if (options.botUid === options.serverUid) return "the bots' user must not be the server's";
  if (options.serverGid !== undefined && options.botGid === options.serverGid) return "the bots' group must not be the server's";
  if (!isAbsolute(options.socketPath)) return "the socket path must be absolute";
  if (!options.roots.length || !options.roots.every(isAbsolute)) return "at least one absolute root is needed";
  return null;
}

/** Signals the engine's process group while its leader is alive; once it was reaped the group id may name another. */
function signalGroup(child: ChildProcess, alive: boolean, signal: NodeJS.Signals): void {
  if (!alive || !child.pid) return;
  try { process.kill(-child.pid, signal); } catch {}
}

/** One running process, from Linux's /proc/<pid>/stat (`pid (comm) state ppid ... starttime`, the 22nd field). */
export interface ProcEntry { pid: number; ppid: number; uid: number; start: string; zombie: boolean }

export function listProcesses(proc = "/proc"): ProcEntry[] {
  const entries: ProcEntry[] = [];
  for (const name of readdirSync(proc)) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(join(proc, name, "stat"), "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      entries.push({ pid: Number(name), ppid: Number(fields[1]), uid: statSync(join(proc, name)).uid, start: fields[19] ?? "", zombie: fields[0] === "Z" });
    } catch {}
  }
  return entries;
}

/** Security: every process of the bots' user belongs to an engine the helper started. A process is an engine's while it
 * descends from that engine's leader, and stays its once seen so, after `setsid` or after its parent exits (Linux then
 * gives it to PID 1). Once an engine's leader exits, `sweep` kills what is still its; a process never seen under a live
 * leader (one that left within a single look) is killed at the next sweep, whichever engine ends. */
export class BotProcesses {
  private readonly leaders = new Set<number>();
  private readonly owner = new Map<string, number>();
  private readonly botUid: number;
  private readonly list: () => ProcEntry[];
  constructor(botUid: number, list: () => ProcEntry[] = listProcesses) {
    this.botUid = botUid;
    this.list = list;
  }

  started(leader: number): void {
    this.leaders.add(leader);
  }

  /** Records which engine each of the bots' processes belongs to. */
  look(): ProcEntry[] {
    const processes = this.list();
    const byPid = new Map(processes.map((entry) => [entry.pid, entry]));
    const key = (entry: ProcEntry) => `${entry.pid}:${entry.start}`;
    const ownerOf = (entry: ProcEntry): number | null => {
      for (let at: ProcEntry | undefined = entry, hops = 0; at && hops < 4096; at = byPid.get(at.ppid), hops += 1) {
        if (this.leaders.has(at.pid) && at.uid === this.botUid) return at.pid;
        const known = this.owner.get(key(at));
        if (known !== undefined) return known;
      }
      return null;
    };
    const present = new Set<string>();
    for (const entry of processes) {
      if (entry.uid !== this.botUid) continue;
      present.add(key(entry));
      const leader = ownerOf(entry);
      if (leader !== null) this.owner.set(key(entry), leader);
    }
    for (const seen of this.owner.keys()) if (!present.has(seen)) this.owner.delete(seen);
    return processes;
  }

  /** The leader `leader` exited: kills what was its, and every process of the bots' user no live engine owns. */
  ended(leader: number, kill: (pid: number) => void = (pid) => { try { process.kill(pid, "SIGKILL"); } catch {} }): void {
    this.leaders.delete(leader);
    for (let round = 0; round < 10; round += 1) {
      const strays = this.look().filter((entry) => {
        if (entry.uid !== this.botUid || entry.zombie) return false;
        const owner = this.owner.get(`${entry.pid}:${entry.start}`);
        return owner === undefined || !this.leaders.has(owner);
      });
      if (!strays.length) return;
      for (const entry of strays) kill(entry.pid);
    }
  }
}

/** How often the helper looks at the bots' processes while an engine runs. */
const LOOK_MS = 1_000;

/** A process the engine left behind may hold its output open; the exit is reported this long after at most. */
const DRAIN_MS = 2_000;

function serve(socket: Socket, policy: HelperPolicy, log: (line: string) => void, processes: BotProcesses | null): void {
  let child: ChildProcess | null = null;
  let alive = false;
  let refused = false;
  const open = () => !socket.destroyed && !socket.writableEnded;
  const send = (type: number, payload?: Buffer | string) => {
    if (open()) socket.write(frame(type, payload));
  };
  const refuse = (refusal: Refusal) => {
    if (refused) return;
    refused = true;
    log(`refused a request: ${refusal}`);
    send(FRAME.refused, refusal);
    socket.end();
  };
  const start = (order: SpawnOrder) => {
    // Security: libuv drops every supplementary group when it sets uid and gid, so the engine has the bots' group only.
    const umask = process.umask(0o007);
    let spawned: ChildProcess;
    try {
      spawned = spawn(order.argv[0]!, order.argv.slice(1), { cwd: order.cwd, env: order.env, uid: policy.botUid, gid: policy.botGid, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    } finally {
      process.umask(umask);
    }
    child = spawned;
    alive = true;
    const leader = spawned.pid;
    if (leader) processes?.started(leader);
    let outputs = 2;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let timer: NodeJS.Timeout | null = null;
    const report = () => {
      if (!exit) return;
      if (timer) clearTimeout(timer);
      const done = exit;
      exit = null;
      send(FRAME.exit, JSON.stringify(done));
      socket.end();
    };
    const relay = (stream: NodeJS.ReadableStream, type: number) => {
      stream.on("data", (chunk: Buffer) => {
        if (!open()) return;
        if (!socket.write(frame(type, chunk))) {
          stream.pause();
          socket.once("drain", () => stream.resume());
        }
      });
      stream.on("end", () => { outputs -= 1; if (outputs === 0) report(); });
    };
    relay(spawned.stdout!, FRAME.stdout);
    relay(spawned.stderr!, FRAME.stderr);
    spawned.stdin!.on("error", () => {});
    spawned.once("error", (error: NodeJS.ErrnoException) => {
      alive = false;
      send(FRAME.stderr, `fluffybot box: could not start ${order.argv[0]}: ${error.code ?? error.message}\n`);
      exit = { code: 127, signal: null };
      report();
    });
    spawned.once("exit", (code, signal) => {
      alive = false;
      if (leader) processes?.ended(leader);
      exit = { code, signal };
      if (outputs === 0) report();
      else timer = setTimeout(report, DRAIN_MS);
    });
  };
  const reader = new FrameReader((type, payload) => {
    if (!child) {
      if (type !== FRAME.order) return refuse("malformed");
      let raw: unknown;
      try { raw = JSON.parse(payload.toString("utf8")); } catch { return refuse("malformed"); }
      const checked = checkOrder(raw, policy);
      if (!checked.ok) return refuse(checked.refusal);
      start(checked.order);
      return;
    }
    if (type === FRAME.stdin) child.stdin?.write(payload);
    else if (type === FRAME.stdinEnd) child.stdin?.end();
    else if (type === FRAME.signal) {
      const name = payload.toString("utf8");
      if (ALLOWED_SIGNALS.has(name)) signalGroup(child, alive, name as NodeJS.Signals);
    }
  });
  socket.on("data", (chunk: Buffer) => {
    try { reader.push(chunk); } catch { socket.destroy(); }
  });
  socket.on("error", () => {});
  socket.on("close", () => { if (child) signalGroup(child, alive, "SIGKILL"); });
}

/** `chown` is a test seam: a test that is not root cannot give the socket away. */
export function startHelper(options: HelperOptions, chown: (path: string, uid: number, gid: number) => void = chownSync): Promise<Server> {
  const problem = checkHelperOptions(options);
  if (problem) return Promise.reject(new Error(`fluffybot box helper: ${problem}`));
  const log = options.log ?? ((line: string) => process.stderr.write(`[fluffybot box helper] ${line}\n`));
  const policy: HelperPolicy = { botUid: options.botUid, botGid: options.botGid, roots: options.roots.map((root) => realpathSync(root)) };
  rmSync(options.socketPath, { force: true });
  // Security: only a root helper sweeps; one that is not root runs engines as its own user, whose every process it would kill.
  const processes = process.getuid?.() === 0 ? new BotProcesses(options.botUid) : null;
  const looking = processes ? setInterval(() => { try { processes.look(); } catch {} }, LOOK_MS) : null;
  looking?.unref();
  const server = createServer((socket) => serve(socket, policy, log, processes));
  server.once("close", () => { if (looking) clearInterval(looking); });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // Security: the socket is born 0600 and root's, so nobody but root can connect before it is handed to the server.
    const umask = process.umask(0o177);
    try {
      server.listen(options.socketPath, () => {
        try {
          chown(options.socketPath, options.serverUid, options.serverGid ?? -1);
          chmodSync(options.socketPath, 0o600);
        } catch (error) {
          server.close();
          reject(error);
          return;
        }
        server.off("error", reject);
        resolve(server);
      });
    } finally {
      process.umask(umask);
    }
  });
}

export function parseHelperArgs(argv: readonly string[]): HelperOptions {
  const roots: string[] = [];
  const values: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--(socket|server-uid|server-gid|bot-uid|bot-gid|root)=(.+)$/.exec(arg);
    if (!match) throw new Error(`unexpected argument ${arg}`);
    if (match[1] === "root") roots.push(match[2]!);
    else values[match[1]!] = match[2]!;
  }
  const id = (name: string) => (values[name] !== undefined && /^\d+$/.test(values[name]!) ? Number(values[name]) : NaN);
  return {
    socketPath: values.socket ?? "",
    serverUid: id("server-uid"),
    ...(values["server-gid"] !== undefined ? { serverGid: id("server-gid") } : {}),
    botUid: id("bot-uid"),
    botGid: id("bot-gid"),
    roots,
  };
}

if (process.argv[1] && /user-helper\.(?:[mc]?js|ts)$/.test(process.argv[1])) {
  let options: HelperOptions;
  try {
    options = parseHelperArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[fluffybot box helper] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  startHelper(options).then(
    () => process.stderr.write(`[fluffybot box helper] listening; engines run as uid ${options.botUid}\n`),
    (error) => {
      process.stderr.write(`[fluffybot box helper] ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
