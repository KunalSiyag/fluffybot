import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentboxV2Client } from "./agentbox/client-v2.ts";
import { createFakeAgentboxV2, FAKE_V2_BASE, type FakeAgentboxV2 } from "./agentbox/fake-agentbox-v2.ts";
import { createHomeBackup, HOME_BACKUP_FILES, homeFingerprint, loginChangedAt, packHome, unpackHome } from "./fluffybot-home-backup.ts";
import { SessionRegistry } from "./sessions.ts";

const KEY = "gmi-test-key-0123456789";
// A home is packed with GNU tar inside FluffyBot's Linux container; the tar Windows ships is bsdtar, which has no --warning options.
const NO_GNU_TAR = process.platform === "win32";

let dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  dirs.push(dir);
  return dir;
};

/** A FluffyBot home as the container has it: the server's state with a live database, and an agent's login. */
function home(): { root: string; stateDir: string; db: DatabaseSync } {
  const root = temp("home");
  const data = join(root, ".fluffybot");
  const stateDir = join(data, "fluffybot");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(data, "config.json"), JSON.stringify({ composio: { key: "connected" } }));
  writeFileSync(join(data, "bots.json"), "[]");
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(join(root, ".claude", "credentials.json"), "signed-in");
  mkdirSync(join(root, ".cache", "big"), { recursive: true });
  writeFileSync(join(root, ".cache", "big", "blob"), "x".repeat(10_000));
  const db = new DatabaseSync(join(data, "messages.db"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE messages (text TEXT); INSERT INTO messages VALUES ('hello from before the restart');");
  return { root, stateDir, db };
}

beforeEach(() => { dirs = []; });
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

describe("a packed home", () => {
  it.skipIf(NO_GNU_TAR)("brings back every file and a database a running server is still writing to", async () => {
    const source = home();
    const work = temp("work");
    await packHome(source.root, KEY, join(work, "home.bin"), work);
    source.db.close();

    const target = temp("restored");
    writeFileSync(join(target, "stale"), "from the empty container");
    await unpackHome(join(work, "home.bin"), target, KEY);
    expect(readFileSync(join(target, ".fluffybot", "config.json"), "utf8")).toContain("connected");
    expect(readFileSync(join(target, ".claude", "credentials.json"), "utf8")).toBe("signed-in");
    expect(existsSync(join(target, ".cache"))).toBe(false);
    const restored = new DatabaseSync(join(target, ".fluffybot", "messages.db"));
    expect(restored.prepare("SELECT text FROM messages").all()).toEqual([{ text: "hello from before the restart" }]);
    restored.close();
  });

  it.skipIf(NO_GNU_TAR)("cannot be opened with another key, and leaves the home as it was", async () => {
    const source = home();
    const work = temp("work");
    await packHome(source.root, KEY, join(work, "home.bin"), work);
    source.db.close();
    const target = temp("restored");
    writeFileSync(join(target, "keep"), "untouched");
    await expect(unpackHome(join(work, "home.bin"), target, "another-gmi-key-000")).rejects.toThrow();
    expect(readdirSync(target)).toEqual(["keep"]);
  });

  it("has a fingerprint that ignores files that change on their own", () => {
    const source = home();
    const before = homeFingerprint(source.root);
    writeFileSync(join(source.root, ".fluffybot", "server.lease"), String(Date.now()));
    writeFileSync(join(source.root, ".cache", "big", "more"), "cache");
    expect(homeFingerprint(source.root)).toBe(before);
    writeFileSync(join(source.root, ".fluffybot", "config.json"), "{}");
    expect(homeFingerprint(source.root)).not.toBe(before);
    source.db.close();
  });
});

describe.skipIf(NO_GNU_TAR)("home backups in the person's GMI account", () => {
  let fake: FakeAgentboxV2;
  let clock: number;
  let unreachable = false;
  const service = (root: string, stateDir: string, extra: { restoreForMs?: number; key?: string; knownKeys?: string[]; register?: boolean; checkEveryMs?: number; logs?: string[] } = {}) => createHomeBackup({
    root, stateDir, key: () => extra.key ?? KEY, knownKeys: () => extra.knownKeys ?? [], template: "fluffybot-desktop", log: (line) => { extra.logs?.push(line); },
    ...(extra.register ? { templateSpec: { name: "fluffybot-desktop", image: "docker.io/example/fluffybot-sandbox:1", idc: "us-central-iowa16", product: "gmi.sandbox.medium" } } : {}),
    ...(extra.checkEveryMs ? { checkEveryMs: extra.checkEveryMs } : {}),
    client: (apiKey) => {
      // GMI takes every key of one account; the fake takes one, so each key here stands for a key of that account.
      const client = new AgentboxV2Client({ apiKey: apiKey ? KEY : "", baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {}, retryDelaysMs: [] });
      const launch = client.launch.bind(client);
      client.launch = async (ref, params) => {
        if (unreachable) throw new Error("GMI did not answer");
        return launch(ref, params);
      };
      return client;
    },
    now: () => clock, sleep: async (ms) => { clock += ms; }, ...(extra.restoreForMs ? { restoreForMs: extra.restoreForMs } : {}),
  });
  const backupSnapshots = () => [...fake.snapshots.values()].filter((snapshot) => snapshot.metadata.fluffybot_home_backup === "1");
  const liveSandboxes = () => [...fake.sandboxes.values()].filter((sandbox) => sandbox.state !== "deleted");

  beforeEach(() => {
    fake = createFakeAgentboxV2({ apiKey: KEY });
    unreachable = false;
    clock = Date.parse("2026-11-18T10:00:00Z");
  });

  it("saves the home as a snapshot, leaves no sandbox running, and skips a home that has not changed", async () => {
    const source = home();
    const backup = service(source.root, source.stateDir);
    expect(await backup.backupNow()).toBe("saved");
    expect(backupSnapshots()).toHaveLength(1);
    expect(backupSnapshots()[0]!.status).toBe("ready");
    expect(liveSandboxes()).toEqual([]);
    expect(await backup.backupNow()).toBe("unchanged");
    expect(backupSnapshots()).toHaveLength(1);
    source.db.close();
  });

  it("puts the newest backup back when the container comes back empty", async () => {
    const source = home();
    const first = service(source.root, source.stateDir);
    await first.backupNow();
    clock += 60_000;
    source.db.exec("INSERT INTO messages VALUES ('the newest message')");
    await first.backupNow();
    source.db.close();

    const empty = temp("empty");
    const restarted = service(empty, join(empty, ".fluffybot", "fluffybot"));
    expect(await restarted.restoreIfEmpty()).toBe("restored");
    const db = new DatabaseSync(join(empty, ".fluffybot", "messages.db"));
    expect(db.prepare("SELECT text FROM messages").all()).toEqual([{ text: "hello from before the restart" }, { text: "the newest message" }]);
    db.close();
    expect(readFileSync(join(empty, ".claude", "credentials.json"), "utf8")).toBe("signed-in");
    expect(liveSandboxes()).toEqual([]);
  });

  it("opens with a newer key of the account the old FluffyBot saw, and with no other key", async () => {
    const NEW_KEY = "gmi-new-key-after-rotation";
    const source = home();
    await service(source.root, source.stateDir, { knownKeys: [NEW_KEY] }).backupNow();
    source.db.close();
    expect(Object.keys(backupSnapshots()[0]!.metadata).filter((name) => /^k\d$/.test(name))).toHaveLength(2);

    const stranger = temp("stranger");
    expect(await service(stranger, join(stranger, ".fluffybot", "fluffybot"), { key: "someone-elses-key-0000", restoreForMs: 1 }).restoreIfEmpty()).toBe("failed");
    expect(existsSync(join(stranger, ".claude"))).toBe(false);

    const rotated = temp("rotated");
    expect(await service(rotated, join(rotated, ".fluffybot", "fluffybot"), { key: NEW_KEY }).restoreIfEmpty()).toBe("restored");
    expect(readFileSync(join(rotated, ".claude", "credentials.json"), "utf8")).toBe("signed-in");
  });

  it("leaves a home that already has data alone, and starts a first FluffyBot empty", async () => {
    const source = home();
    expect(await service(source.root, source.stateDir).restoreIfEmpty()).toBe("not-empty");
    source.db.close();
    const empty = temp("empty");
    expect(await service(empty, join(empty, ".fluffybot", "fluffybot")).restoreIfEmpty()).toBe("none");
  });

  it("keeps the three newest backups and never touches a bot computer's snapshots", async () => {
    const source = home();
    const backup = service(source.root, source.stateDir);
    fake.snapshots.set("bot-snap", {
      snapshot_id: "bot-snap", idc_name: "us-central-iowa16", status: "ready", source_sandbox_id: "sb-x",
      metadata: { fluffybot: "1", boat_id: "box_1" }, created_at: "2026-11-01T00:00:00Z", files: new Map(), settleAfter: 0,
    });
    for (let index = 0; index < 5; index += 1) {
      writeFileSync(join(source.root, ".fluffybot", "config.json"), JSON.stringify({ index }));
      clock += 60_000;
      await backup.backupNow();
    }
    expect(backupSnapshots()).toHaveLength(3);
    expect(fake.snapshots.has("bot-snap")).toBe(true);
    source.db.close();
  });

  it("restores a backup a box released as Dotbox made: its metadata role, its folder names and its Template's name", async () => {
    fake = createFakeAgentboxV2({ apiKey: KEY, template: "dotbox-desktop" });
    const root = temp("dotbox-home");
    const stateDir = join(root, ".openmausbot", "dotbox");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "adapter-token"), "old-token");
    writeFileSync(join(root, ".openmausbot", "config.json"), JSON.stringify({ composio: { key: "connected" } }));
    mkdirSync(join(root, ".claude"));
    writeFileSync(join(root, ".claude", "credentials.json"), "signed-in");
    expect(await service(root, stateDir).backupNow()).toBe("saved");
    for (const snapshot of fake.snapshots.values()) {
      const { fluffybot_home_backup: _role, ...rest } = snapshot.metadata;
      snapshot.metadata = { ...rest, dotbox_home_backup: "1" };
    }

    const empty = temp("empty");
    mkdirSync(join(empty, ".fluffybot", "fluffybot"), { recursive: true });
    writeFileSync(join(empty, ".fluffybot", "fluffybot", "handover-gave-up.json"), "{}");
    const restarted = service(empty, join(empty, ".fluffybot", "fluffybot"));
    expect(await restarted.restoreIfEmpty()).toBe("restored");
    expect(readFileSync(join(empty, ".fluffybot", "config.json"), "utf8")).toContain("connected");
    expect(readFileSync(join(empty, ".fluffybot", "fluffybot", "adapter-token"), "utf8")).toBe("old-token");
    expect(readFileSync(join(empty, ".claude", "credentials.json"), "utf8")).toBe("signed-in");
    expect(readlinkSync(join(empty, ".openmausbot"))).toBe(".fluffybot");
    expect(readlinkSync(join(empty, ".fluffybot", "dotbox"))).toBe("fluffybot");
    expect(liveSandboxes()).toEqual([]);
    expect(fake.callsTo("POST", /^\/sandboxes$/).every((launch) => launch.body && (launch.body as { metadata?: Record<string, string> }).metadata?.fluffybot_home_backup === "1")).toBe(true);
  });

  it("registers the computer Template when the account has none under any name, and backs up once GMI has built it", async () => {
    fake = createFakeAgentboxV2({ apiKey: KEY, template: "someone-elses-template" });
    const source = home();
    await expect(service(source.root, source.stateDir).backupNow()).rejects.toThrow(/fluffybot-desktop not found/);
    expect(fake.callsTo("POST", /^\/templates$/)).toEqual([]);
    await expect(service(source.root, source.stateDir, { register: true }).backupNow()).rejects.toThrow(/registered the computer Template fluffybot-desktop/);
    expect(fake.callsTo("POST", /^\/templates$/).map((call) => (call.body as { name: string }).name)).toEqual(["fluffybot-desktop"]);
    await expect(service(source.root, source.stateDir, { register: true }).backupNow()).rejects.toThrow(/not ready/);
    source.db.close();
  });

  it("saves a renewed engine login at the next check instead of waiting out the interval", async () => {
    const source = home();
    const backup = service(source.root, source.stateDir, { checkEveryMs: 5 });
    await backup.backupNow();
    const savedAt = clock;
    clock += 60_000;
    writeFileSync(join(source.root, ".fluffybot", "config.json"), "{\"ordinary\":true}");
    backup.start();
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(backupSnapshots(), "an ordinary change waits for the interval").toHaveLength(1);
      const login = join(source.root, ".claude", ".credentials.json");
      mkdirSync(dirname(login), { recursive: true });
      writeFileSync(login, "{\"fixture\":\"not a credential\"}");
      utimesSync(login, new Date(savedAt + 30_000), new Date(savedAt + 30_000));
      expect(loginChangedAt(source.root)).toBe(savedAt + 30_000);
      await vi.waitFor(() => expect(backupSnapshots()).toHaveLength(2));
    } finally {
      await backup.stop();
      await backup.settled();
    }
    source.db.close();
  });

  it("brings back email and portal sessions from a backup taken while the server runs, and a real crash still drops them", async () => {
    const source = home();
    const file = join(source.root, ".fluffybot", "sessions.json");
    const options = { file, now: () => clock, emailScopes: () => ["client" as const], portalMembership: true };
    const running = new SessionRegistry(options);
    const { credential } = running.openPairing({ label: "phone" });
    const phone = running.exchange({ code: credential, label: "phone", source: "10.0.0.2" });
    if (!phone.ok) throw new Error(phone.error);
    const email = running.issue({ label: "browser", email: "person@example.test", scopes: ["client"] });
    const portal = running.issuePortal({ email: "person@example.test", grant: "g".repeat(43), scopes: ["client"] });
    expect(existsSync(`${file}.open`)).toBe(true);
    await service(source.root, source.stateDir).backupNow();
    source.db.close();

    const empty = temp("empty");
    const logs: string[] = [];
    clock += 4 * 60_000;
    expect(await service(empty, join(empty, ".fluffybot", "fluffybot"), { logs }).restoreIfEmpty()).toBe("restored");
    const restoredFile = join(empty, ".fluffybot", "sessions.json");
    const restored = new SessionRegistry({ ...options, file: restoredFile });
    expect(restored.authenticate(email.token)?.id).toBe(email.session.id);
    expect(restored.authenticate(portal.token)?.id).toBe(portal.session.id);
    expect(restored.authenticate(phone.token)?.id).toBe(phone.session.id);
    expect(logs.join("\n")).toMatch(/^home backup: restored the backup from 2026-11-18T10:00:\d\d\.\d{3}Z, 4 min old; sessions: 3 kept, 0 dropped; missing: none$/m);

    const afterCrash = new SessionRegistry({ ...options, file: restoredFile });
    expect(afterCrash.authenticate(email.token)).toBeNull();
    expect(afterCrash.authenticate(phone.token)?.id).toBe(phone.session.id);
    afterCrash.close();
  });

  it("saves a change once the home has been still for half a minute, not at the next fixed check", async () => {
    const source = home();
    const backup = service(source.root, source.stateDir, { checkEveryMs: 5 });
    await backup.backupNow();
    clock += 5 * 60_000;
    source.db.exec("INSERT INTO messages VALUES ('said a minute before the restart')");
    const changedAt = clock;
    backup.start();
    try {
      for (let step = 0; step < 200 && backupSnapshots().length < 2; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        clock += 1_000;
      }
      expect(backupSnapshots()).toHaveLength(2);
      expect(clock - changedAt).toBeLessThan(60_000);
    } finally {
      await backup.stop();
      await backup.settled();
    }
    source.db.close();

    const empty = temp("empty");
    expect(await service(empty, join(empty, ".fluffybot", "fluffybot")).restoreIfEmpty()).toBe("restored");
    const db = new DatabaseSync(join(empty, ".fluffybot", "messages.db"));
    expect(db.prepare("SELECT text FROM messages").all()).toContainEqual({ text: "said a minute before the restart" });
    db.close();
  });

  it("on a stop, takes one last backup of what the writers saved on their way out", async () => {
    const source = home();
    const file = join(source.root, ".fluffybot", "sessions.json");
    const registry = new SessionRegistry({ file, now: () => clock, emailScopes: () => ["client"] });
    const backup = service(source.root, source.stateDir, { checkEveryMs: 60_000 });
    await backup.backupNow();
    backup.start();
    const email = registry.issue({ label: "browser", email: "person@example.test", scopes: ["client"] });
    clock += 10_000;
    expect(await backup.finalBackup(async () => {
      registry.close();
      source.db.exec("INSERT INTO messages VALUES ('written while stopping')");
      source.db.close();
    })).toBe("saved");
    expect(backupSnapshots()).toHaveLength(2);
    expect(liveSandboxes()).toEqual([]);

    const empty = temp("empty");
    expect(await service(empty, join(empty, ".fluffybot", "fluffybot")).restoreIfEmpty()).toBe("restored");
    const db = new DatabaseSync(join(empty, ".fluffybot", "messages.db"));
    expect(db.prepare("SELECT text FROM messages").all()).toContainEqual({ text: "written while stopping" });
    db.close();
    const restored = new SessionRegistry({ file: join(empty, ".fluffybot", "sessions.json"), now: () => clock, emailScopes: () => ["client"] });
    expect(restored.authenticate(email.token)?.id).toBe(email.session.id);
    restored.close();
  });

  it("takes no last backup of a home that has moved away or was never started", async () => {
    const source = home();
    const backup = service(source.root, source.stateDir);
    let stopped = 0;
    expect(await backup.finalBackup(async () => { stopped += 1; })).toBe("off");
    expect(stopped).toBe(1);
    expect(backupSnapshots()).toEqual([]);
    expect(liveSandboxes()).toEqual([]);
    source.db.close();
  });

  it("clears away backup sandboxes left behind under the earlier metadata role too", async () => {
    const source = home();
    const backup = service(source.root, source.stateDir, { checkEveryMs: 5 });
    await backup.backupNow();
    const client = new AgentboxV2Client({ apiKey: KEY, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {}, retryDelaysMs: [] });
    const { taskId: left } = await client.launch(fake.template.id, { metadata: { dotbox_home_backup: "1" }, idcName: "us-central-iowa16", autoPause: false });
    clock += 10 * 60_000;
    backup.start();
    try {
      await vi.waitFor(() => expect(fake.sandboxes.get(left)?.state).toBe("deleted"));
    } finally {
      await backup.stop();
      await backup.settled();
    }
    source.db.close();
  });

  it("starts without a backup it cannot read in time, and keeps that backup from being pruned", async () => {
    const source = home();
    await service(source.root, source.stateDir).backupNow();
    source.db.close();
    const saved = backupSnapshots()[0]!.snapshot_id;

    const empty = temp("empty");
    const stateDir = join(empty, ".fluffybot", "fluffybot");
    unreachable = true;
    const restarted = service(empty, stateDir, { restoreForMs: 60_000 });
    expect(await restarted.restoreIfEmpty()).toBe("failed");
    unreachable = false;
    expect(JSON.parse(readFileSync(join(stateDir, HOME_BACKUP_FILES.pinned), "utf8")).id).toBe(saved);

    for (let index = 0; index < 4; index += 1) {
      writeFileSync(join(empty, `note-${index}`), "new");
      clock += 6 * 60_000;
      await restarted.backupNow();
    }
    expect(fake.snapshots.has(saved)).toBe(true);
  });
});
