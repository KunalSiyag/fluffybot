import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";

// The app's modules use extensionless relative imports (Metro and tsc resolve them); Node needs the ".ts".
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const here = dirname(fileURLToPath(import.meta.url));
const phone = join(here, "..");
const repo = join(phone, "..", "..");
const novnc = join(repo, "node_modules", "@novnc", "novnc");
const source = (path: string) => pathToFileURL(join(phone, "src", path)).href;

const { decodeBase64, encodeBase64 } = await import(source("computer/base64.ts"));
const { KEYSYM, pageScript, parsePageEvent, textKeysyms } = await import(source("computer/protocol.ts"));
const { PageFeed } = await import(source("computer/feed.ts"));
const { NativeChannel } = await import(source("computer/page/channel.ts"));
const { describeComputer, computerLabel } = await import(source("computer/describe.ts"));

type Command = { t: string; [key: string]: unknown };

function runScript(script: string): Command[] {
  const received: Command[] = [];
  const window = { fluffybotVnc: { receive: (commands: Command[]) => received.push(...commands) } };
  assert.equal(new Function("window", "script", "return eval(script)")(window, script), true);
  return received;
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, what: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await tick(5);
  }
}

test("the generated viewer bundle matches its sources", () => {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", join(here, "gen-novnc.mts"), "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("base64 matches Node for every tail length, views and large buffers", () => {
  for (let length = 0; length < 200; length += 1) {
    const bytes = new Uint8Array(randomBytes(length));
    const expected = Buffer.from(bytes).toString("base64");
    assert.equal(encodeBase64(bytes), expected);
    assert.deepEqual(decodeBase64(expected), bytes);
  }
  const big = new Uint8Array(randomBytes(1_000_003));
  const started = performance.now();
  const encoded = encodeBase64(big);
  const encodeMs = performance.now() - started;
  assert.equal(encoded, Buffer.from(big).toString("base64"));
  const decodeStarted = performance.now();
  assert.deepEqual(decodeBase64(encoded), big);
  const decodeMs = performance.now() - decodeStarted;
  console.log(`  1 MB: encode ${encodeMs.toFixed(1)} ms, decode ${decodeMs.toFixed(1)} ms`);
  const view = big.subarray(7, 70_007);
  assert.equal(encodeBase64(view), Buffer.from(view).toString("base64"));
  assert.deepEqual(decodeBase64("YWI"), Uint8Array.from([0x61, 0x62]));
  assert.deepEqual(decodeBase64("YQ"), Uint8Array.from([0x61]));
  assert.deepEqual(decodeBase64(""), new Uint8Array(0));
  assert.throws(() => decodeBase64("YW!h"));
  assert.throws(() => decodeBase64("Y"));
});

test("page scripts carry commands intact, including line separators", () => {
  const text = `a${String.fromCharCode(0x2028)}b${String.fromCharCode(0x2029)}c"</script>`;
  const script = pageScript([{ t: "text", text }, { t: "keys", keysyms: [KEYSYM.Control, 0x63] }]);
  assert.ok(!script.includes(String.fromCharCode(0x2028)));
  assert.deepEqual(runScript(script), [{ t: "text", text }, { t: "keys", keysyms: [KEYSYM.Control, 0x63] }]);
  assert.deepEqual(textKeysyms("aB\n\t€"), [0x61, 0x42, KEYSYM.Return, KEYSYM.Tab, 0x010020ac]);
});

test("page events are validated", () => {
  assert.deepEqual(parsePageEvent('{"t":"send","session":3,"b":"AQI="}'), { t: "send", session: 3, b: "AQI=" });
  assert.deepEqual(parsePageEvent('{"t":"disconnected","session":3}'), { t: "disconnected", session: 3, clean: false });
  assert.equal(parsePageEvent('{"t":"send","session":"3","b":"AQI="}'), null);
  assert.equal(parsePageEvent('{"t":"send","session":1.5,"b":""}'), null);
  assert.equal(parsePageEvent('{"t":"navigate","url":"https://example.com"}'), null);
  assert.equal(parsePageEvent("not json"), null);
});

test("the feed holds everything until the page is ready, keeps order and merges one session's bytes", async () => {
  const scripts: string[] = [];
  const feed = new PageFeed({ deliver: (script: string) => scripts.push(script), intervalMs: 5 });
  feed.command({ t: "start", session: 1, password: "pw", viewOnly: true });
  feed.command({ t: "open", session: 1 });
  feed.data(1, Uint8Array.from([1, 2]));
  feed.data(1, Uint8Array.from([3]));
  feed.data(2, Uint8Array.from([9]));
  feed.command({ t: "closed", session: 1, code: 1000, reason: "" });
  await tick(20);
  assert.equal(scripts.length, 0);
  feed.setReady(true);
  await tick(20);
  const commands = scripts.flatMap(runScript);
  assert.deepEqual(commands.map((command) => command.t), ["start", "open", "data", "data", "closed"]);
  assert.deepEqual(decodeBase64(commands[2]!.b as string), Uint8Array.from([1, 2, 3]));
  assert.equal(commands[3]!.session, 2);
});

test("the feed splits large bursts into bounded scripts without losing bytes", async () => {
  const scripts: string[] = [];
  const feed = new PageFeed({ deliver: (script: string) => scripts.push(script), intervalMs: 1, maxBatchBytes: 1000 });
  feed.setReady(true);
  const payload = new Uint8Array(randomBytes(4321));
  for (let offset = 0; offset < payload.length; offset += 700) feed.data(7, payload.subarray(offset, offset + 700));
  await until(() => scripts.flatMap(runScript).reduce((sum, command) => sum + decodeBase64(command.b as string).length, 0) === payload.length, "all bytes");
  assert.ok(scripts.length >= 5);
  const joined = Buffer.concat(scripts.flatMap(runScript).map((command) => decodeBase64(command.b as string)));
  assert.deepEqual(new Uint8Array(joined), payload);
  for (const script of scripts) for (const command of runScript(script)) assert.ok(decodeBase64(command.b as string).length <= 1000);
});

test("the channel satisfies noVNC's Websock and behaves like a WebSocket", async () => {
  const globals = globalThis as Record<string, unknown>;
  globals.window = globalThis;
  const { default: Websock } = await import(pathToFileURL(join(novnc, "core", "websock.js")).href);
  delete globals.window;
  const sent: Uint8Array[] = [];
  let closeRequests = 0;
  const channel = new NativeChannel((bytes: Uint8Array) => sent.push(bytes), () => { closeRequests += 1; });
  const sock = new Websock();
  const log: unknown[] = [];
  sock.on("open", () => log.push("open"));
  sock.on("message", () => log.push("message"));
  sock.on("close", (event: { code: number; reason: string }) => log.push(["close", event.code, event.reason]));
  sock.on("error", () => log.push("error"));
  sock.attach(channel);
  assert.equal(sock.readyState, "connecting");
  assert.throws(() => channel.send(Uint8Array.from([1])));
  channel.received(Uint8Array.from([1]));
  assert.equal(sock.rQlen(), 0);
  channel.opened();
  assert.equal(sock.readyState, "open");
  channel.received(Uint8Array.from([0, 2, 3, 4, 5]).subarray(1));
  assert.equal(sock.rQlen(), 4);
  assert.equal(sock.rQshift32(), 0x02030405);
  sock.sQpush8(7);
  sock.sQpush16(0x0102);
  sock.flush();
  sock.sQpush8(9);
  sock.flush();
  assert.deepEqual(sent, [Uint8Array.from([7, 1, 2]), Uint8Array.from([9])]);
  channel.failed();
  sock.close();
  assert.equal(closeRequests, 1);
  assert.equal(sock.readyState, "closing");
  channel.closed(1006, "gone");
  channel.closed(1000, "twice");
  assert.equal(sock.readyState, "closed");
  assert.deepEqual(log, ["open", "message", "error", ["close", 1006, "gone"]]);
});

test("computer status maps the server's shapes", () => {
  const cloud = { id: "b1", computer: "cloud" };
  assert.equal(describeComputer(cloud, { surface: "cloud", backend: "box", configured: false, box: null }).setup, "unconfigured");
  assert.equal(describeComputer(cloud, { surface: "cloud", backend: "box", configured: true, box: null }).setup, "missing");
  assert.equal(describeComputer({ id: "b2" }, { surface: "browser", configured: false, backend: "box" }).setup, "not-cloud");
  const ready = describeComputer(cloud, { surface: "cloud", backend: "box", configured: true, box: { boxId: "x", state: "running", desktopAvailable: null } });
  assert.equal(ready.state, "ready");
  assert.equal(ready.viewerTarget, "cloud/b1");
  assert.equal(ready.desktopAvailable, true);
  assert.equal(describeComputer(cloud, { configured: true, box: { boxId: "x", state: "archived", desktopAvailable: null } }).state, "asleep");
  assert.equal(describeComputer(cloud, { configured: true, box: { boxId: "x", state: "resuming", desktopAvailable: null } }).state, "starting");
  assert.equal(describeComputer(cloud, { configured: true, box: { boxId: "x", state: "error", desktopAvailable: null } }).state, "error");
  const auto = describeComputer({ id: "b3" }, { surface: "cloud", configured: true, box: { boxId: "x", state: "idle", desktopAvailable: true } });
  assert.equal(auto.viewerTarget, "cloud/b3");
  assert.equal(auto.manageable, false);
  const team = describeComputer({ id: "b4" }, { surface: "cloud", backend: "box", teamComputer: { id: "t1", name: "Desk" }, configured: true, box: { boxId: "x", state: "ready", desktopAvailable: true } });
  assert.equal(team.viewerTarget, "cloud/computer_t1");
  assert.equal(team.manageable, false);
  assert.equal(describeComputer({ id: "b5" }, { surface: "cloud", backend: "vps", configured: true, container: "running", ready: true }).viewerTarget, "vps/b5");
  assert.equal(computerLabel("ready", true), "Working…");
  assert.equal(computerLabel("ready", false), "Idle");
  assert.equal(computerLabel("unknown", false), "");
});

function fakeContext(canvas: { width: number; height: number }) {
  const imageData = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(Math.max(0, width * height * 4)) });
  const state: Record<string | symbol, unknown> = {
    canvas,
    getImageData: (_x: number, _y: number, width: number, height: number) => imageData(width, height),
    createImageData: (width: number, height: number) => imageData(width, height),
  };
  return new Proxy(state, {
    get: (target, property) => (property in target ? target[property] : () => undefined),
    set: (target, property, value) => {
      target[property] = value;
      return true;
    },
  });
}

class FakeVncServer {
  stage: "version" | "security" | "auth" | "init" | "normal" = "version";
  inbound: number[] = [];
  authResponse: number[] = [];
  readonly challenge = Array.from(randomBytes(16));
  keyEvents: Array<{ down: number; keysym: number }> = [];
  updateRequests = 0;
  readonly push: (bytes: Uint8Array) => void;
  readonly width: number;
  readonly height: number;

  constructor(push: (bytes: Uint8Array) => void, width: number, height: number) {
    this.push = push;
    this.width = width;
    this.height = height;
  }

  start() {
    this.push(new TextEncoder().encode("RFB 003.008\n"));
  }

  receive(bytes: Uint8Array) {
    this.inbound.push(...bytes);
    for (;;) {
      if (!this.step()) return;
    }
  }

  private take(count: number): number[] | null {
    if (this.inbound.length < count) return null;
    return this.inbound.splice(0, count);
  }

  private step(): boolean {
    switch (this.stage) {
      case "version": {
        const version = this.take(12);
        if (!version) return false;
        assert.equal(String.fromCharCode(...version), "RFB 003.008\n");
        this.push(Uint8Array.from([1, 2]));
        this.stage = "security";
        return true;
      }
      case "security": {
        const choice = this.take(1);
        if (!choice) return false;
        assert.equal(choice[0], 2);
        this.push(Uint8Array.from(this.challenge));
        this.stage = "auth";
        return true;
      }
      case "auth": {
        const response = this.take(16);
        if (!response) return false;
        this.authResponse = response;
        this.push(Uint8Array.from([0, 0, 0, 0]));
        this.stage = "init";
        return true;
      }
      case "init": {
        const shared = this.take(1);
        if (!shared) return false;
        assert.equal(shared[0], 1);
        const name = new TextEncoder().encode("Fixture desktop");
        const init = new Uint8Array(24 + name.length);
        const view = new DataView(init.buffer);
        view.setUint16(0, this.width);
        view.setUint16(2, this.height);
        init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0], 4);
        view.setUint32(20, name.length);
        init.set(name, 24);
        this.push(init);
        this.stage = "normal";
        return true;
      }
      case "normal":
        return this.message();
    }
  }

  private message(): boolean {
    const type = this.inbound[0];
    if (type === undefined) return false;
    const need = (count: number) => this.inbound.length >= count;
    switch (type) {
      case 0:
        return Boolean(need(20) && this.take(20));
      case 2: {
        if (!need(4)) return false;
        const count = (this.inbound[2]! << 8) | this.inbound[3]!;
        return Boolean(need(4 + 4 * count) && this.take(4 + 4 * count));
      }
      case 3:
        if (!this.take(10)) return false;
        this.updateRequests += 1;
        return true;
      case 4: {
        const event = this.take(8);
        if (!event) return false;
        this.keyEvents.push({ down: event[1]!, keysym: ((event[4]! << 24) | (event[5]! << 16) | (event[6]! << 8) | event[7]!) >>> 0 });
        return true;
      }
      case 5:
        return Boolean(this.take(6));
      case 150:
        return Boolean(this.take(10));
      default:
        throw new Error(`unexpected client message type ${type}`);
    }
  }

  sendRawUpdate() {
    const pixels = this.width * this.height * 4;
    const update = new Uint8Array(4 + 12 + pixels);
    const view = new DataView(update.buffer);
    view.setUint16(2, 1);
    view.setUint16(8, this.width);
    view.setUint16(10, this.height);
    view.setInt32(12, 0);
    for (let index = 16; index < update.length; index += 1) update[index] = index & 0xff;
    this.push(update);
  }
}

test("the generated page drives a real noVNC handshake through the bridge", async () => {
  const { Window } = await import("happy-dom");
  const { VIEWER_SCRIPT } = await import(source("computer/novnc.generated.ts"));
  const { default: legacyCrypto } = await import(pathToFileURL(join(novnc, "core", "crypto", "crypto.js")).href);

  const win = new Window({ url: "https://fluffybot.test/", width: 390, height: 800 });
  win.document.body.innerHTML = '<div id="screen"></div>';
  const pageEvents: Array<Record<string, unknown>> = [];
  let feed: InstanceType<typeof PageFeed> | null = null;
  const sessionId = 4;
  const password = randomBytes(4).toString("hex");
  let server: FakeVncServer | null = null;

  const pageWindow = win as unknown as Record<string, unknown>;
  pageWindow.ReactNativeWebView = {
    postMessage(message: string) {
      const event = parsePageEvent(message);
      assert.ok(event, `unparseable page event ${message}`);
      pageEvents.push(event);
      if (event.t === "ready") feed?.setReady(true);
      if (event.t === "send" && event.session === sessionId) server?.receive(decodeBase64(event.b));
    },
  };
  Object.defineProperty(pageWindow, "isSecureContext", { value: true });
  const canvasPrototype = (win as unknown as { HTMLCanvasElement: { prototype: Record<string, unknown> } }).HTMLCanvasElement.prototype;
  canvasPrototype.getContext = function getContext(this: { width: number; height: number }) {
    return fakeContext(this);
  };

  const globals = globalThis as Record<string, unknown>;
  const installed: Record<string, PropertyDescriptor | undefined> = {};
  const install = (name: string, value: unknown) => {
    installed[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  install("window", win);
  install("document", win.document);
  install("navigator", win.navigator);
  install("MutationObserver", pageWindow.MutationObserver);
  install("Image", pageWindow.Image);
  install("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  install("ImageData", class {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  });

  try {
    feed = new PageFeed({
      deliver: (script: string) => {
        assert.equal(runInThisContext(script), true);
      },
    });
    await import(`data:text/javascript;base64,${Buffer.from(VIEWER_SCRIPT).toString("base64")}`);
    await until(() => pageEvents.some((event) => event.t === "ready"), "page ready");
    assert.equal(typeof pageWindow.fluffybotVnc, "object");

    server = new FakeVncServer((bytes) => feed!.data(sessionId, bytes), 400, 300);
    feed.command({ t: "start", session: sessionId, password, viewOnly: true });
    feed.command({ t: "open", session: sessionId });
    server.start();
    await until(() => pageEvents.some((event) => event.t === "connected" && event.session === sessionId), "RFB connect");

    const key = legacyCrypto.importKey("raw", password.split("").map((char) => char.charCodeAt(0)), { name: "DES-ECB" }, false, ["encrypt"]);
    assert.deepEqual(server.authResponse, Array.from(legacyCrypto.encrypt({ name: "DES-ECB" }, key, Uint8Array.from(server.challenge))));

    await until(() => server!.updateRequests >= 1, "the first update request");
    const requestsBefore = server.updateRequests;
    server.sendRawUpdate();
    await until(() => server!.updateRequests > requestsBefore, "an update request after a 480 KB frame");

    feed.command({ t: "keys", keysyms: [KEYSYM.Escape] });
    await tick(30);
    assert.equal(server.keyEvents.length, 0, "view-only must not send keys");
    feed.command({ t: "viewOnly", value: false });
    feed.command({ t: "keys", keysyms: [KEYSYM.Control, 0x63] });
    feed.command({ t: "text", text: "Hi" });
    await until(() => server!.keyEvents.length >= 8, "key events");
    assert.deepEqual(server.keyEvents, [
      { down: 1, keysym: KEYSYM.Control },
      { down: 1, keysym: 0x63 },
      { down: 0, keysym: 0x63 },
      { down: 0, keysym: KEYSYM.Control },
      { down: 1, keysym: 0x48 },
      { down: 0, keysym: 0x48 },
      { down: 1, keysym: 0x69 },
      { down: 0, keysym: 0x69 },
    ]);

    feed.command({ t: "closed", session: sessionId, code: 1006, reason: "gone" });
    await until(() => pageEvents.some((event) => event.t === "disconnected" && event.session === sessionId), "disconnect");
    assert.ok(!pageEvents.some((event) => event.t === "problem"), JSON.stringify(pageEvents.filter((event) => event.t === "problem")));
  } finally {
    feed?.clear();
    for (const [name, descriptor] of Object.entries(installed)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globals[name];
    }
    await win.happyDOM.abort();
    win.close();
  }
});
