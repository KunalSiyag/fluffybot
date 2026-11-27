import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { autostartEntry, createOpenAtLogin, HIDDEN_ARG, installOpenAtLogin } from "./open-at-login.mjs";

/** Electron's login item API on macOS and Windows: one item per name, as Windows keeps one Run entry per name. */
function fakeApp({ openAtLogin = false, isPackaged = true } = {}) {
  const items = new Map(openAtLogin ? [["FluffyBot", { args: [] }]] : []);
  return {
    isPackaged, items, wasOpenedAtLogin: false,
    getLoginItemSettings() {
      return { openAtLogin: items.size > 0, wasOpenedAtLogin: this.wasOpenedAtLogin, launchItems: [...items].map(([name, item]) => ({ name, args: item.args, enabled: true })) };
    },
    setLoginItemSettings({ openAtLogin: on, args = [], name = "FluffyBot" }) { if (on) items.set(name, { args }); else items.delete(name); },
  };
}

const temp = async t => { const dir = await mkdtemp(path.join(os.tmpdir(), "fluffybot-open-at-login-")); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };

test("macOS: the person's own login item opens the window, and lending never takes it away", async t => {
  const dir = await temp(t);
  const app = fakeApp();
  const login = createOpenAtLogin({ app, file: path.join(dir, "mac.json"), platform: "darwin", home: dir });
  assert.equal(login.chosen(), false);
  login.choose(true);
  assert.equal(login.chosen(), true);
  app.wasOpenedAtLogin = true;
  assert.equal(login.startedHidden(), false, "a launch from the person's own item opens the window");
  login.follow(true);
  login.follow(false);
  assert.equal(login.chosen(), true, "lending stopping leaves it");
  login.choose(false);
  assert.equal(app.getLoginItemSettings().openAtLogin, false);
});

test("macOS: choosing it while lending added one makes it the person's, so it opens the window and stays", async t => {
  const dir = await temp(t);
  const app = fakeApp();
  const login = createOpenAtLogin({ app, file: path.join(dir, "mac.json"), platform: "darwin", home: dir });
  login.follow(true);
  assert.equal(login.chosen(), false, "lending's own item is not the person's choice");
  login.choose(true);
  app.wasOpenedAtLogin = true;
  assert.deepEqual([login.chosen(), login.startedHidden()], [true, false]);
  login.follow(false);
  assert.equal(app.getLoginItemSettings().openAtLogin, true);
});

test("Windows: the person's item has a name of its own, apart from lending's hidden one", async t => {
  const dir = await temp(t);
  const app = fakeApp();
  const login = createOpenAtLogin({ app, file: path.join(dir, "win.json"), platform: "win32", home: dir, argv: ["FluffyBot.exe"] });
  login.follow(true);
  login.choose(true);
  assert.equal(login.chosen(), true);
  assert.deepEqual(app.items.get("FluffyBot at login"), { args: [] }, "no hidden flag");
  login.follow(false);
  assert.equal(login.chosen(), true, "lending stopping leaves it");
  login.choose(false);
  assert.equal(login.chosen(), false);
});

/** Electron 43's login item API on Windows: one Run entry per name (the AppUserModelId unless named), `openAtLogin` true
 * only for that default entry with exactly the asked `args`, and `launchItems` listing every entry for this executable. */
function windowsApp(entries = []) {
  const items = new Map(entries.map(({ name, args = [], enabled = true }) => [name, { args, enabled }]));
  const DEFAULT = "electron.app.FluffyBot";
  return {
    isPackaged: true, items,
    getLoginItemSettings({ args = [] } = {}) {
      const own = items.get(DEFAULT);
      return {
        openAtLogin: Boolean(own) && JSON.stringify(own.args) === JSON.stringify(args),
        launchItems: [...items].map(([name, item]) => ({ name, path: "C:\\FluffyBot\\FluffyBot.exe", args: item.args, scope: "user", enabled: item.enabled })),
      };
    },
    setLoginItemSettings({ openAtLogin: on, args = [], name = DEFAULT }) { if (on) items.set(name, { args, enabled: true }); else items.delete(name); },
  };
}

test("Windows: Settings shows on while Windows already starts the app, even from lending's hidden entry", async t => {
  const dir = await temp(t);
  const app = windowsApp([{ name: "electron.app.FluffyBot", args: ["--fluffybot-hidden"] }]);
  const login = createOpenAtLogin({ app, file: path.join(dir, "win.json"), platform: "win32", home: dir, argv: ["FluffyBot.exe"] });
  const handlers = new Map();
  installOpenAtLogin({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, guard: (_channel, handler) => handler, loginItem: login, changed: () => {} });
  assert.deepEqual(await handlers.get("open-at-login:state")({}), { available: true, on: true });
  app.items.get("electron.app.FluffyBot").enabled = false;
  assert.equal(login.chosen(), false, "an entry turned off in Task Manager starts nothing");
});

test("Windows: turning it off removes every entry that starts the app, and lending adds none until it is on again", async t => {
  const dir = await temp(t);
  const app = windowsApp([{ name: "electron.app.FluffyBot", args: ["--fluffybot-hidden"] }, { name: "FluffyBot at login" }]);
  const login = createOpenAtLogin({ app, file: path.join(dir, "win.json"), platform: "win32", home: dir, argv: ["FluffyBot.exe"] });
  login.choose(false);
  assert.deepEqual([...app.items.keys()], []);
  login.follow(true);
  assert.equal(login.chosen(), false, "lending keeps to the person's choice");
  login.choose(true);
  login.follow(true);
  assert.deepEqual([...app.items].sort(), [["FluffyBot at login", { args: [], enabled: true }], ["electron.app.FluffyBot", { args: ["--fluffybot-hidden"], enabled: true }]]);
});

test("Linux: the person's autostart entry has no hidden flag and no lending mark, and lending never removes it", async t => {
  const dir = await temp(t);
  const config = path.join(dir, "config");
  const entry = path.join(config, "autostart", "fluffybot.desktop");
  const login = createOpenAtLogin({ app: fakeApp(), file: path.join(dir, "linux.json"), platform: "linux", home: dir, env: { XDG_CONFIG_HOME: config, APPIMAGE: "/home/me/FluffyBot.AppImage" } });
  login.choose(true);
  assert.equal(await readFile(entry, "utf8"), autostartEntry("/home/me/FluffyBot.AppImage", { lending: false }));
  assert.doesNotMatch(await readFile(entry, "utf8"), /--fluffybot-hidden|X-FluffyBot-Lending/);
  assert.equal(login.chosen(), true);
  login.follow(false);
  assert.equal(existsSync(entry), true, "lending stopping leaves it");
  login.choose(false);
  assert.equal(existsSync(entry), false);
});

test("a build that cannot add a login item offers no switch and changes nothing", async t => {
  const dir = await temp(t);
  const app = fakeApp({ isPackaged: false });
  const login = createOpenAtLogin({ app, file: path.join(dir, "dev.json"), platform: "darwin", home: dir });
  const handlers = new Map();
  let redraws = 0;
  installOpenAtLogin({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, guard: (_channel, handler) => handler, loginItem: login, changed: () => redraws++ });
  assert.deepEqual(await handlers.get("open-at-login:state")({}), { available: false, on: false });
  await handlers.get("open-at-login:set")({}, true);
  assert.equal(app.getLoginItemSettings().openAtLogin, false);
  const packaged = createOpenAtLogin({ app: fakeApp(), file: path.join(dir, "mac.json"), platform: "darwin", home: dir });
  installOpenAtLogin({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, guard: (_channel, handler) => handler, loginItem: packaged, changed: () => redraws++ });
  assert.deepEqual(await handlers.get("open-at-login:set")({}, true), { available: true, on: true });
  assert.deepEqual(await handlers.get("open-at-login:set")({}, "yes"), { available: true, on: false }, "only a real true turns it on");
  assert.equal(redraws, 3, "the app menu's item is drawn again after each change");
});

const dotboxLendingEntry = [
  "[Desktop Entry]", "Type=Application", "Name=Dotbox", 'Exec="/home/me/Dotbox.AppImage" --omb-hidden', "NoDisplay=true",
  "X-GNOME-Autostart-enabled=true", "X-Dotbox-Lending=true", "",
].join("\n");

test("Linux: lending's entry from before the rename becomes fluffybot.desktop, starting this app hidden, and the old file goes", async t => {
  const dir = await temp(t);
  const config = path.join(dir, "config");
  const earlier = path.join(config, "autostart", "openmausbot.desktop");
  await mkdir(path.dirname(earlier), { recursive: true });
  await writeFile(earlier, dotboxLendingEntry);
  const login = createOpenAtLogin({ app: fakeApp(), file: path.join(dir, "linux.json"), platform: "linux", home: dir, env: { XDG_CONFIG_HOME: config, APPIMAGE: "/home/me/FluffyBot.AppImage" } });
  const entry = path.join(config, "autostart", "fluffybot.desktop");
  assert.equal(await readFile(entry, "utf8"), autostartEntry("/home/me/FluffyBot.AppImage"));
  assert.equal(existsSync(earlier), false);
  assert.equal(login.chosen(), false, "still lending's own, not the person's");
  login.follow(false);
  assert.equal(existsSync(entry), false, "lending stopping removes it as its own");
});

test("Linux: an entry marked the OpenMausBot way is lending's too; the person's own old entry stays the person's", async t => {
  for (const [mark, lending] of [["X-OpenMausBot-Lending=true", true], [null, false]]) {
    const dir = await temp(t);
    const config = path.join(dir, "config");
    const earlier = path.join(config, "autostart", "openmausbot.desktop");
    await mkdir(path.dirname(earlier), { recursive: true });
    await writeFile(earlier, dotboxLendingEntry.replace("X-Dotbox-Lending=true", mark ?? "").replace(" --omb-hidden", lending ? " --omb-hidden" : ""));
    const login = createOpenAtLogin({ app: fakeApp(), file: path.join(dir, "linux.json"), platform: "linux", home: dir, env: { XDG_CONFIG_HOME: config, APPIMAGE: "/opt/FluffyBot.AppImage" } });
    assert.equal(await readFile(path.join(config, "autostart", "fluffybot.desktop"), "utf8"), autostartEntry("/opt/FluffyBot.AppImage", { lending }));
    assert.equal(login.chosen(), !lending);
    assert.equal(existsSync(earlier), false);
  }
});

test("Linux: when fluffybot.desktop is there already, an old file is only removed", async t => {
  const dir = await temp(t);
  const config = path.join(dir, "config");
  await mkdir(path.join(config, "autostart"), { recursive: true });
  const entry = path.join(config, "autostart", "fluffybot.desktop");
  await writeFile(entry, autostartEntry("/home/me/FluffyBot.AppImage", { lending: false }));
  await writeFile(path.join(config, "autostart", "openmausbot.desktop"), dotboxLendingEntry);
  createOpenAtLogin({ app: fakeApp(), file: path.join(dir, "linux.json"), platform: "linux", home: dir, env: { XDG_CONFIG_HOME: config } });
  assert.equal(await readFile(entry, "utf8"), autostartEntry("/home/me/FluffyBot.AppImage", { lending: false }));
  assert.equal(existsSync(path.join(config, "autostart", "openmausbot.desktop")), false);
});

test("a launch from a login item an earlier version added, with its --omb-hidden, starts hidden as well", async t => {
  const dir = await temp(t);
  for (const platform of ["linux", "win32"]) {
    for (const [argv, hidden] of [[["/home/me/Dotbox.AppImage", "--omb-hidden"], true], [["/home/me/FluffyBot.AppImage", "--fluffybot-hidden"], true], [["/home/me/FluffyBot.AppImage"], false]]) {
      const login = createOpenAtLogin({ app: fakeApp({ isPackaged: false }), file: path.join(dir, "x.json"), platform, home: dir, env: { XDG_CONFIG_HOME: path.join(dir, "c") }, argv });
      assert.equal(login.startedHidden(), hidden, `${platform} ${argv.join(" ")}`);
    }
  }
  assert.equal(HIDDEN_ARG, "--fluffybot-hidden", "new entries carry the new argument");
});
