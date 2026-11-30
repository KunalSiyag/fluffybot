import assert from "node:assert/strict";
import test from "node:test";

import { installDesktopViewer } from "./desktop-viewer-main.mjs";

const VIEWER_URL = "https://desktop.example.test/vnc.html?_token=synthetic";

function fakeContents() {
  const sent = [], handlers = {};
  return {
    sent,
    handlers,
    send: (...args) => sent.push(args),
    isDestroyed: () => false,
    on: (name, handler) => { handlers[name] = handler; },
    focus: () => {},
    getURL: () => VIEWER_URL,
    setWindowOpenHandler: handler => { handlers.windowOpen = handler; },
    session: { setPermissionCheckHandler: () => {}, setPermissionRequestHandler: () => {} },
  };
}

function fixture() {
  const windows = [], handlers = new Map(), guarded = [], opened = [];
  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      this.events = {};
      this.loaded = [];
      this.webContents = fakeContents();
      windows.push(this);
    }
    static fromWebContents(contents) { return [owner, other].find(win => win.webContents === contents) ?? null; }
    isDestroyed() { return this.destroyed; }
    on(name, handler) { this.events[name] = handler; }
    once(name, handler) { this.events[name] = handler; }
    close() { this.destroyed = true; this.events.closed?.(); }
    loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
    setTitle() {}
    show() {}
    focus() {}
  }
  const owner = { webContents: fakeContents(), isDestroyed: () => false, once: () => {} };
  const other = { webContents: fakeContents(), isDestroyed: () => false, once: () => {} };
  installDesktopViewer({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    localOnly: (channel, handler) => { guarded.push(channel); return handler; },
    BrowserWindow,
    WebContentsView: class {},
    shell: { openExternal: async url => { opened.push(url); } },
    nativeTheme: { shouldUseDarkColors: false },
    icon: "/synthetic/app-icon.png",
    mainWindow: () => owner,
  });
  const invoke = (channel, sender, ...args) => handlers.get(channel)({ sender }, ...args);
  return { windows, handlers, guarded, opened, owner, other, invoke };
}

test("every viewer and two-desktop channel is registered once, in order, behind the local-origin guard", () => {
  const f = fixture();
  const channels = ["desktop-viewer:open", "desktop-workspace:open", "desktop-workspace:layout", "desktop-workspace:set-interactive",
    "desktop-workspace:close", "desktop-viewer:close", "desktop-viewer:state-now"];
  assert.deepEqual([...f.handlers.keys()], channels);
  assert.deepEqual(f.guarded, channels);
});

test("the viewer opens as a sandboxed child in its own partition and reports its context to its owner", () => {
  const f = fixture();
  assert.equal(f.invoke("desktop-viewer:open", f.owner.webContents, VIEWER_URL, "  Bot desktop  ", "context-a"), true);
  const [viewer] = f.windows;
  assert.equal(viewer.options.parent, f.owner);
  assert.equal(viewer.options.title, "Bot desktop");
  assert.equal(viewer.options.icon, "/synthetic/app-icon.png");
  assert.equal(viewer.options.webPreferences.sandbox, true);
  assert.equal(viewer.options.webPreferences.nodeIntegration, false);
  assert.equal(viewer.options.webPreferences.partition, "fluffybot-desktop-viewer");
  assert.deepEqual(viewer.loaded, [new URL(VIEWER_URL).toString()]);
  assert.deepEqual(f.owner.webContents.sent, [["desktop-viewer:state", { open: true, contextId: "context-a" }]]);
  assert.deepEqual(f.invoke("desktop-viewer:state-now", f.owner.webContents), { open: true, contextId: "context-a" });
});

test("only the current context closes the viewer, and closing clears its state", () => {
  const f = fixture();
  f.invoke("desktop-viewer:open", f.owner.webContents, VIEWER_URL, "Desktop", "context-a");
  assert.equal(f.invoke("desktop-viewer:close", f.owner.webContents, "context-b"), false);
  assert.equal(f.windows[0].destroyed, false);
  assert.equal(f.invoke("desktop-viewer:close", f.owner.webContents, "context-a"), true);
  assert.equal(f.windows[0].destroyed, true);
  assert.deepEqual(f.owner.webContents.sent.at(-1), ["desktop-viewer:state", { open: false, contextId: "context-a" }]);
  assert.deepEqual(f.invoke("desktop-viewer:state-now", f.owner.webContents), { open: false, contextId: null });
});

test("a new viewer replaces the previous one and tells the previous owner its context closed", () => {
  const f = fixture();
  f.invoke("desktop-viewer:open", f.other.webContents, VIEWER_URL, "Desktop", "context-a");
  f.invoke("desktop-viewer:open", f.owner.webContents, VIEWER_URL, "Desktop", "context-b");
  assert.equal(f.windows[0].destroyed, true);
  assert.deepEqual(f.other.webContents.sent.at(-1), ["desktop-viewer:state", { open: false, contextId: "context-a" }]);
  assert.deepEqual(f.invoke("desktop-viewer:state-now", f.owner.webContents), { open: true, contextId: "context-b" });
});

test("the viewer sends other origins to the system browser and refuses a missing owner", () => {
  const f = fixture();
  f.invoke("desktop-viewer:open", f.owner.webContents, VIEWER_URL, "Desktop", null);
  const { handlers } = f.windows[0].webContents;
  assert.deepEqual(handlers.windowOpen({ url: "https://elsewhere.example.test/" }), { action: "deny" });
  let prevented = false;
  handlers["will-navigate"]({ preventDefault: () => { prevented = true; } }, "https://elsewhere.example.test/page");
  assert.equal(prevented, true);
  assert.deepEqual(f.opened, ["https://elsewhere.example.test/", "https://elsewhere.example.test/page"]);
  assert.throws(() => f.invoke("desktop-viewer:open", {}, VIEWER_URL, "Desktop", null), /window is unavailable/);
});

test("the two-desktop view answers only the main window, and does nothing before it exists", () => {
  const f = fixture();
  for (const channel of ["desktop-workspace:open", "desktop-workspace:layout", "desktop-workspace:set-interactive", "desktop-workspace:close"]) {
    assert.throws(() => f.invoke(channel, f.other.webContents, null), /only to the main app window/);
  }
  assert.equal(f.invoke("desktop-workspace:layout", f.owner.webContents, []), false);
  assert.equal(f.invoke("desktop-workspace:set-interactive", f.owner.webContents, null), true);
  assert.equal(f.invoke("desktop-workspace:set-interactive", f.owner.webContents, "context-a"), false);
  assert.equal(f.invoke("desktop-workspace:close", f.owner.webContents, "context-a"), true);
});
