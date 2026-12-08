import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runClient, type ClientIo } from "./user-client.ts";
import { BotProcesses, checkHelperOptions, checkOrder, FRAME, frame, FrameReader, MAX_FRAME, parseHelperArgs, startHelper, type HelperPolicy, type ProcEntry } from "./user-helper.ts";

const scratch = mkdtempSync(join(tmpdir(), "fluffybot-user-helper-"));
const root = realpathSync(join(scratch));
const inside = join(root, "inside");
const outside = mkdtempSync(join(tmpdir(), "fluffybot-user-helper-outside-"));
mkdirSync(inside, { recursive: true });
symlinkSync(outside, join(inside, "escape"));
const policy: HelperPolicy = { botUid: 4242, botGid: 4243, roots: [inside] };
const order = (patch: Record<string, unknown> = {}) => ({ argv: ["/bin/true"], cwd: inside, env: { PATH: "/usr/bin:/bin" }, ...patch });

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("what the root helper agrees to start", () => {
  it("takes an argv, a folder inside its roots and plain environment names, and returns the folder's real path", () => {
    const checked = checkOrder(order({ cwd: join(inside, ".") }), policy);
    expect(checked).toEqual({ ok: true, order: { argv: ["/bin/true"], cwd: inside, env: { PATH: "/usr/bin:/bin" } } });
  });

  it("refuses anything but exactly argv, cwd and env", () => {
    for (const raw of [null, "x", [], {}, order({ shell: "/bin/sh -c id" }), { argv: ["/bin/true"], cwd: inside }]) {
      expect(checkOrder(raw, policy)).toEqual({ ok: false, refusal: "malformed" });
    }
  });

  it("refuses an empty argv, a non-string argument or a NUL inside one", () => {
    for (const argv of [[], [""], [1], ["/bin/echo", "a\0b"], "/bin/true", Array(5000).fill("x")]) {
      expect(checkOrder(order({ argv }), policy), JSON.stringify(argv).slice(0, 40)).toEqual({ ok: false, refusal: "bad-argv" });
    }
  });

  it("refuses a folder outside its roots, including through a link inside them or a .. that climbs out", () => {
    expect(checkOrder(order({ cwd: outside }), policy)).toEqual({ ok: false, refusal: "cwd-outside-roots" });
    expect(checkOrder(order({ cwd: join(inside, "escape") }), policy)).toEqual({ ok: false, refusal: "cwd-outside-roots" });
    expect(checkOrder(order({ cwd: join(inside, "..") }), policy)).toEqual({ ok: false, refusal: "cwd-outside-roots" });
    expect(checkOrder(order({ cwd: "/" }), policy)).toEqual({ ok: false, refusal: "cwd-outside-roots" });
  });

  it("refuses a relative, missing or non-folder working folder", () => {
    for (const cwd of ["inside", join(inside, "missing"), "/bin/true", 7, `${inside}\0`]) {
      expect(checkOrder(order({ cwd }), policy)).toMatchObject({ ok: false });
    }
    expect(checkOrder(order({ cwd: join(inside, "missing") }), policy)).toEqual({ ok: false, refusal: "bad-cwd" });
  });

  it("refuses injected environment: names that smuggle an assignment, non-strings, NULs, and the loader's hooks", () => {
    for (const env of [{ "PATH=/evil:/usr/bin": "x" }, { "A B": "x" }, { "": "x" }, { HOME: 1 }, { HOME: "/data\0/x" }, [], "PATH=/x"]) {
      expect(checkOrder(order({ env }), policy), JSON.stringify(env)).toEqual({ ok: false, refusal: "bad-env" });
    }
    for (const name of ["LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "GCONV_PATH", "GLIBC_TUNABLES", "MALLOC_CHECK_"]) {
      expect(checkOrder(order({ env: { [name]: "/tmp/x.so" } }), policy), name).toEqual({ ok: false, refusal: "env-refused" });
    }
  });

  it("refuses to be set up to start anything as root or as the server", () => {
    const base = { socketPath: "/run/x.sock", serverUid: 1001, serverGid: 1001, botUid: 1002, botGid: 1002, roots: ["/data"] };
    expect(checkHelperOptions(base)).toBeNull();
    expect(checkHelperOptions({ ...base, botUid: 0 })).toMatch(/never root/);
    expect(checkHelperOptions({ ...base, botGid: 0 })).toMatch(/never root/);
    expect(checkHelperOptions({ ...base, serverUid: 0 })).toMatch(/never root/);
    expect(checkHelperOptions({ ...base, botUid: 1001 })).toMatch(/must not be the server's/);
    expect(checkHelperOptions({ ...base, botGid: 1001 })).toMatch(/must not be the server's/);
    expect(checkHelperOptions({ ...base, roots: [] })).toMatch(/root/);
    expect(checkHelperOptions({ ...base, socketPath: "x.sock" })).toMatch(/absolute/);
    expect(checkHelperOptions(parseHelperArgs(["--socket=/run/x.sock", "--server-uid=1001", "--bot-uid=-1", "--bot-gid=1002", "--root=/data"]))).toMatch(/never root/);
    expect(() => parseHelperArgs(["--shell=/bin/sh"])).toThrow(/unexpected/);
  });

  it("frames survive any split, and a frame over the limit drops the connection", () => {
    const seen: Array<[number, string]> = [];
    const reader = new FrameReader((type, payload) => seen.push([type, payload.toString()]));
    const bytes = Buffer.concat([frame(FRAME.stdout, "hello"), frame(FRAME.stdinEnd), frame(FRAME.stderr, "world")]);
    for (const byte of bytes) reader.push(Buffer.from([byte]));
    expect(seen).toEqual([[FRAME.stdout, "hello"], [FRAME.stdinEnd, ""], [FRAME.stderr, "world"]]);
    const huge = Buffer.alloc(5);
    huge[0] = FRAME.stdin;
    huge.writeUInt32BE(MAX_FRAME + 1, 1);
    expect(() => new FrameReader(() => {}).push(huge)).toThrow(/too large/);
  });
});

describe.skipIf(process.getuid?.() === 0)("a command started through the helper (as this test's own user: the root-only proof is user-box.linux.test.ts)", () => {
  const socket = join(scratch, "helper.sock");
  let server: Server;
  const own = { uid: process.getuid!(), gid: process.getgid!() };
  beforeAll(async () => {
    server = await startHelper({ socketPath: socket, serverUid: own.uid + 1, botUid: own.uid, botGid: own.gid, roots: [inside], log: () => {} }, () => {});
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  const io = (input = "") => {
    const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
    let out = "", err = "";
    stdout.on("data", (chunk) => { out += chunk; });
    stderr.on("data", (chunk) => { err += chunk; });
    let forward: ((signal: NodeJS.Signals) => void) | null = null;
    const value: ClientIo = { stdin, stdout, stderr, onSignal: (handler) => { forward = handler; return () => { forward = null; }; } };
    queueMicrotask(() => stdin.end(input));
    return { value, out: () => out, err: () => err, signal: (name: NodeJS.Signals) => forward?.(name) };
  };

  it("makes the socket the server's alone", () => {
    expect(statSync(socket).mode & 0o777).toBe(0o600);
  });

  it("relays stdin, stdout, stderr and the exit code", async () => {
    const pipes = io("ping");
    const script = "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{process.stdout.write('got '+s);process.stderr.write('warn');process.exit(3)})";
    const exit = await runClient({ socket, argv: [process.execPath, "-e", script], cwd: inside, env: {} }, pipes.value);
    expect(exit).toEqual({ code: 3, signal: null });
    expect(pipes.out()).toBe("got ping");
    expect(pipes.err()).toBe("warn");
  });

  it("passes a signal to the engine's whole process group and reports how it died", async () => {
    const pipes = io();
    const running = runClient({ socket, argv: ["/bin/sh", "-c", "sleep 30 & echo started; wait"], cwd: inside, env: { PATH: "/usr/bin:/bin" } }, pipes.value);
    await expect.poll(() => pipes.out()).toContain("started");
    pipes.signal("SIGTERM");
    expect(await running).toEqual({ code: null, signal: "SIGTERM" });
  });

  it("answers a refused order with the refusal and exit 126, starting nothing", async () => {
    const pipes = io();
    expect(await runClient({ socket, argv: ["/bin/true"], cwd: outside, env: {} }, pipes.value)).toEqual({ code: 126, signal: null });
    expect(pipes.err()).toContain("cwd-outside-roots");
    const injected = io();
    expect(await runClient({ socket, argv: ["/bin/true"], cwd: inside, env: { LD_PRELOAD: "/tmp/x.so" } }, injected.value)).toEqual({ code: 126, signal: null });
    expect(injected.err()).toContain("env-refused");
  });

  it("reports a command that cannot start as exit 127", async () => {
    const pipes = io();
    expect(await runClient({ socket, argv: [join(inside, "no-such-engine")], cwd: inside, env: {} }, pipes.value)).toEqual({ code: 127, signal: null });
    expect(pipes.err()).toContain("could not start");
  });

  it("fails, never runs anything another way, when the helper is not there", async () => {
    const pipes = io();
    expect(await runClient({ socket: join(scratch, "absent.sock"), argv: ["/bin/true"], cwd: inside, env: {} }, pipes.value)).toEqual({ code: 126, signal: null });
    expect(pipes.err()).toContain("cannot reach the helper");
  });
});

describe("what an engine leaves behind", () => {
  const BOT = 1002;
  const proc = (pid: number, ppid: number, uid = BOT, zombie = false): ProcEntry => ({ pid, ppid, uid, start: `t${pid}`, zombie });

  it("kills an ended engine's processes, a setsid or orphaned one included, and leaves a live engine's alone", () => {
    let table: ProcEntry[] = [proc(1, 0, 0), proc(10, 1, 0), proc(100, 10), proc(101, 100), proc(102, 101), proc(200, 10), proc(201, 200), proc(300, 1, 1001)];
    const processes = new BotProcesses(BOT, () => table);
    processes.started(100);
    processes.started(200);
    processes.look();
    table = table.filter((entry) => entry.pid !== 101).map((entry) => (entry.pid === 102 ? { ...entry, ppid: 1 } : entry));
    table = table.filter((entry) => entry.pid !== 100);
    const killed: number[] = [];
    processes.ended(100, (pid) => { killed.push(pid); table = table.filter((entry) => entry.pid !== pid); });
    expect(killed).toEqual([102]);
    expect(table.map((entry) => entry.pid)).toEqual([1, 10, 200, 201, 300]);
  });

  it("kills a process of the bots' user no live engine was seen to own, and never another user's or a zombie", () => {
    let table: ProcEntry[] = [proc(1, 0, 0), proc(200, 1), proc(400, 1), proc(401, 1, BOT, true), proc(500, 1, 0)];
    const processes = new BotProcesses(BOT, () => table);
    processes.started(200);
    processes.started(300);
    const killed: number[] = [];
    processes.ended(300, (pid) => { killed.push(pid); table = table.filter((entry) => entry.pid !== pid); });
    expect(killed).toEqual([400]);
  });
});
