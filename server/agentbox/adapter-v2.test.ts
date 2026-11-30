// The Boat-facing adapter over the Sandbox v2 client: same routes as adapter.test.ts, exercising the
// v2 differences (port-URL desktop link, metadata PATCH renames, lifetime and auto_pause on launch).
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startAdapter } from "./adapter.ts";
import type { AdapterOptions } from "./adapter-options.ts";
import { AgentboxV2Client } from "./client-v2.ts";
import { createFakeAgentboxV2, FAKE_V2_BASE, FAKE_V2_DOMAIN, type FakeAgentboxV2 } from "./fake-agentbox-v2.ts";
import { withLegacySandboxCommand } from "../sandbox-commands.ts";

const TOKEN = "adapter-v2-test-token-0123456789";

describe("Agentbox adapter over the Sandbox v2 API", () => {
  let fake: FakeAgentboxV2;
  let server: Server;
  let base: string;
  let adapter: Awaited<ReturnType<typeof startAdapter>>["adapter"];

  async function start(overrides: Partial<AdapterOptions> = {}) {
    const client = new AgentboxV2Client({ apiKey: fake.apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {} });
    const started = await startAdapter({
      client,
      token: TOKEN,
      agent: fake.templateName,
      port: 0,
      pollIntervalMs: 5,
      ...overrides,
    });
    server = started.server;
    base = `${started.url}/api/v1`;
    adapter = started.adapter;
  }

  const call = async (method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; token?: string | null } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", ...init.headers };
    if (init.token !== null) headers.authorization = `Bearer ${init.token ?? TOKEN}`;
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body };
  };

  async function createNamed(name = "fluffybot-0123456789ab-bot-abcdef") {
    const created = await call("POST", "/sandboxes", { body: {}, headers: { "idempotency-key": crypto.randomUUID() } });
    expect(created.status).toBe(202);
    const id = created.body.sandbox.id as string;
    const named = await call("PATCH", `/sandboxes/${id}`, { body: { name } });
    expect(named.status).toBe(200);
    await call("GET", `/sandboxes/${id}`); // settles provisioning -> running in the fake
    return id;
  }

  beforeEach(() => {
    fake = createFakeAgentboxV2();
  });

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("launches on PATCH with Boat identity, a lifetime and auto_pause, and reports ready with a desktop", async () => {
    await start();
    const id = await createNamed();
    const [create] = fake.callsTo("POST", /^\/sandboxes$/);
    expect(create.body).toMatchObject({
      template_id: fake.template.id,
      idc_name: "us-central-iowa16",
      timeout: 86_400,
      auto_pause: true,
      secure: false,
      metadata: { fluffybot: "1", boat_id: id, boat_name: "fluffybot-0123456789ab-bot-abcdef" },
    });
    expect(create.idempotencyKey).toBe(`fluffybot-launch-${id}`);
    const got = await call("GET", `/sandboxes/${id}`);
    expect(got.body.sandbox).toMatchObject({ id, name: "fluffybot-0123456789ab-bot-abcdef", state: "ready", desktopAvailable: true });
  });

  it("hands out the v2 per-port noVNC link once the sandbox is running", async () => {
    fake.launchSettleAfter = 2;
    await start();
    const id = await createNamed();
    expect((await call("POST", `/sandboxes/${id}/desktop?vnc=1`)).body).toEqual({ ok: true, provisioning: true });
    const desktop = await call("POST", `/sandboxes/${id}/desktop?vnc=1`);
    expect(desktop.body.desktopUrl).toBe(
      `https://6080-i00000000000000000001.${FAKE_V2_DOMAIN}/vnc.html?autoconnect=1&resize=scale`,
    );
  });

  it("renames a launched computer through a whole-map metadata PATCH", async () => {
    await start();
    const id = await createNamed();
    const renamed = await call("PATCH", `/sandboxes/${id}`, { body: { name: "new-name" } });
    expect(renamed.status).toBe(200);
    const [patch] = fake.callsTo("PATCH", /^\/sandboxes\/sb-1$/);
    expect(patch.body).toEqual({ metadata: { fluffybot: "1", boat_id: id, boat_name: "new-name" } });
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toMatchObject({ id, name: "new-name" });
    // A rebuilt adapter reads the new name back from Agentbox metadata.
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await start();
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toMatchObject({ id, name: "new-name" });
  });

  it("rebuilds the map after a restart and reconnects for the next command", async () => {
    fake.exec = (command) => ({ exit_code: 0, stdout: `ran ${command}` });
    await start();
    const id = await createNamed();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await start();
    const before = fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/).length;
    const res = await call("POST", `/sandboxes/${id}/commands`, { body: { command: "echo hi" } });
    expect(res.body).toMatchObject({ exitCode: 0, stdout: "ran echo hi" });
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)?.length).toBe(before + 1);
  });

  it("sleeps, wakes with a fresh lifetime, runs the resume command, then works again", async () => {
    fake.pauseSettleAfter = 1;
    fake.resumeSettleAfter = 1;
    const commands: string[] = [];
    fake.exec = (command) => {
      commands.push(command);
      return { exit_code: 0 };
    };
    await start({ resumeCommand: "/usr/local/bin/fluffybot-desktop-start", timeoutSeconds: 3600 });
    const id = await createNamed();
    expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
    await call("GET", `/sandboxes/${id}`);
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archived");

    expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(200);
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/resume$/)[0].body).toEqual({ timeout: 3600 });
    await call("GET", `/sandboxes/${id}`);
    await call("GET", `/sandboxes/${id}`); // running now, but the resume command has to finish first
    await adapter.settle();
    expect(commands).toContain(withLegacySandboxCommand("/usr/local/bin/fluffybot-desktop-start"));
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("ready");
    const connects = fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/).length;
    expect(connects).toBeGreaterThanOrEqual(1); // the resume command re-connected on the fresh token
  });

  it("passes a pinned lifetime and secure flag through to the create", async () => {
    await start({ timeoutSeconds: 7200, autoPause: false, secure: true });
    const id = await createNamed();
    const [create] = fake.callsTo("POST", /^\/sandboxes$/);
    expect(create.body).toMatchObject({ timeout: 7200, auto_pause: false, secure: true });
    expect(fake.sandboxes.get("sb-1")?.trafficToken).toBe("tft-1");
    expect(id).toMatch(/^bx_/);
  });

  it("launches from the Template under its earlier name while the account has no fluffybot-desktop yet", async () => {
    fake = createFakeAgentboxV2({ template: "dotbox-desktop" });
    const lines: string[] = [];
    await start({ agent: "fluffybot-desktop", log: (line) => lines.push(line) });
    const id = await createNamed();
    const [create] = fake.callsTo("POST", /^\/sandboxes$/);
    expect(create.body).toMatchObject({ template_id: fake.template.id, metadata: { fluffybot: "1", boat_id: id } });
    expect(lines).toContain("fluffybot-desktop is missing; computers launch from dotbox-desktop meanwhile");
  });

  it("deletes through the confirmation header and forgets the computer", async () => {
    await start();
    const id = await createNamed();
    expect((await call("DELETE", `/sandboxes/${id}`)).status).toBe(400);
    const removed = await call("DELETE", `/sandboxes/${id}`, { headers: { "x-ascii-confirm-delete": id } });
    expect(removed.status).toBe(202);
    expect(fake.callsTo("DELETE", /^\/sandboxes\/sb-1$/)).toHaveLength(1);
    expect(fake.sandboxes.get("sb-1")?.state).toBe("deleted");
    // v2 keeps deleted records readable; the adapter still answers 404 for them.
    expect((await call("GET", `/sandboxes/${id}`)).status).toBe(404);
    expect((await call("GET", "/sandboxes")).body.sandboxes).toEqual([]);
  });

  describe("with snapshots", () => {
    const startWithSnapshots = (overrides: Partial<AdapterOptions> = {}) =>
      start({ snapshots: true, resumeCommand: "/usr/local/bin/fluffybot-desktop-start", ...overrides });

    async function writeFile(id: string, path: string, content: string) {
      const res = await call("PUT", `/sandboxes/${id}/files?path=${encodeURIComponent(path)}`, { body: { content } });
      expect(res.status).toBe(200);
    }

    async function sleepAndReclaim(id: string) {
      expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
      await adapter.settle();
      const [sandboxId] = [...fake.sandboxes.values()].filter((s) => s.metadata.boat_id === id && s.state !== "deleted").map((s) => s.id);
      fake.reclaim(sandboxId);
    }

    it("snapshots a running computer before pausing it, and reads archiving meanwhile", async () => {
      fake.snapshotSettleAfter = 2;
      await startWithSnapshots();
      const id = await createNamed();
      const stopped = await call("POST", `/sandboxes/${id}/stop`);
      expect(stopped.body.sandbox).toMatchObject({ id, state: "archiving" });
      expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archiving");
      expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(409);
      await adapter.settle();
      const [create] = fake.callsTo("POST", /^\/snapshots$/);
      expect(create.body).toEqual({ sandbox_id: "sb-1", metadata: { fluffybot: "1", boat_id: id, boat_name: "fluffybot-0123456789ab-bot-abcdef" } });
      expect(create.idempotencyKey).toMatch(/^fluffybot-snapshot-[0-9a-f]{24}$/);
      const snapshotAt = fake.calls.indexOf(create);
      const pauseAt = fake.calls.indexOf(fake.callsTo("POST", /^\/sandboxes\/sb-1\/pause$/)[0]);
      expect(pauseAt).toBeGreaterThan(snapshotAt);
      expect([...fake.snapshots.values()].map((s) => s.status)).toEqual(["ready"]);
      expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archived");
    });

    it("still pauses when the snapshot fails", async () => {
      await startWithSnapshots();
      const id = await createNamed();
      fake.failNext("POST /snapshots", 400);
      expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
      await adapter.settle();
      expect(fake.snapshots.size).toBe(0);
      expect(fake.sandboxes.get("sb-1")?.state).toMatch(/^paus/);
    });

    it("wakes a reclaimed computer from its snapshot with its files, under the same id", async () => {
      const commands: string[] = [];
      fake.exec = (command) => {
        commands.push(command);
        return { exit_code: 0 };
      };
      await startWithSnapshots();
      const id = await createNamed();
      await writeFile(id, "/root/notes.txt", "remember me");
      await sleepAndReclaim(id);

      // A restarted adapter knows the computer only from its snapshot.
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await startWithSnapshots();
      expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toEqual({ id, name: "fluffybot-0123456789ab-bot-abcdef", state: "archived", desktopAvailable: false });
      expect((await call("GET", "/sandboxes")).body.sandboxes).toEqual([{ id, name: "fluffybot-0123456789ab-bot-abcdef", state: "archived", desktopAvailable: false }]);
      expect((await call("POST", `/sandboxes/${id}/stop`)).body.sandbox.state).toBe("archived");

      const woke = await call("POST", `/sandboxes/${id}/resume`);
      expect(woke.body.sandbox).toMatchObject({ id, state: "provisioning" });
      const restore = fake.callsTo("POST", /^\/sandboxes$/).at(-1)!;
      const [snapshotId] = fake.snapshots.keys();
      expect(restore.body).toMatchObject({ snapshot_id: snapshotId, idc_name: "us-central-iowa16", metadata: { fluffybot: "1", boat_id: id } });
      expect(restore.body).not.toHaveProperty("template_id");
      expect(restore.idempotencyKey).toMatch(new RegExp(`^fluffybot-restore-${id}-[0-9a-f]{12}$`));

      expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("provisioning");
      await adapter.settle();
      expect(commands).toContain(withLegacySandboxCommand("/usr/local/bin/fluffybot-desktop-start"));
      expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toMatchObject({ id, state: "ready", desktopAvailable: true });
      const file = await call("GET", `/sandboxes/${id}/files?path=${encodeURIComponent("/root/notes.txt")}`);
      expect(file.body.content).toBe("remember me");
      expect((await call("GET", "/sandboxes")).body.sandboxes).toHaveLength(1);
    });

    it("keeps a computer and its snapshots marked with the earlier name dotbox, and marks it fluffybot from then on", async () => {
      const commands: string[] = [];
      fake.exec = (command) => {
        commands.push(command);
        return { exit_code: 0 };
      };
      await startWithSnapshots();
      const running = await createNamed("dotbox-running-computer");
      const asleep = await createNamed("dotbox-sleeping-computer");
      await writeFile(asleep, "/root/notes.txt", "from before the rename");
      await sleepAndReclaim(asleep);
      for (const sandbox of fake.sandboxes.values()) {
        sandbox.metadata = { dotbox: "1", boat_id: sandbox.metadata.boat_id!, boat_name: sandbox.metadata.boat_name! };
      }
      for (const snapshot of fake.snapshots.values()) {
        snapshot.metadata = { dotbox: "1", boat_id: snapshot.metadata.boat_id!, boat_name: snapshot.metadata.boat_name! };
      }

      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await startWithSnapshots();
      expect((await call("GET", "/sandboxes")).body.sandboxes).toMatchObject([
        { id: running, name: "dotbox-running-computer", state: "ready" },
        { id: asleep, name: "dotbox-sleeping-computer", state: "archived", desktopAvailable: false },
      ]);
      expect((await call("GET", `/sandboxes/${running}`)).body.sandbox).toMatchObject({ id: running, state: "ready" });
      expect((await call("PATCH", `/sandboxes/${running}`, { body: { name: "renamed" } })).status).toBe(200);
      expect(fake.sandboxes.get("sb-1")!.metadata).toEqual({ fluffybot: "1", boat_id: running, boat_name: "renamed" });

      expect((await call("POST", `/sandboxes/${asleep}/resume`)).body.sandbox).toMatchObject({ id: asleep, state: "provisioning" });
      expect(fake.callsTo("POST", /^\/sandboxes$/).at(-1)!.body).toMatchObject({ metadata: { fluffybot: "1", boat_id: asleep } });
      await call("GET", `/sandboxes/${asleep}`);
      await adapter.settle();
      expect(commands).toContain('c=/usr/local/bin/fluffybot-desktop-start; [ -x "$c" ] || c=/usr/local/bin/dotbox-desktop-start; "$c"');
      const file = await call("GET", `/sandboxes/${asleep}/files?path=${encodeURIComponent("/root/notes.txt")}`);
      expect(file.body.content).toBe("from before the rename");
    });

    it("wakes from the same snapshot twice when no newer one was taken", async () => {
      await startWithSnapshots();
      const id = await createNamed();
      await sleepAndReclaim(id);
      expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(200);
      await call("GET", `/sandboxes/${id}`);
      await adapter.settle();
      fake.reclaim("sb-2");
      expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(200);
      expect(fake.sandboxes.get("sb-3")?.metadata.boat_id).toBe(id);
    });

    it("keeps only the newest snapshot once the one a computer woke from is free", async () => {
      await startWithSnapshots();
      const id = await createNamed();
      await sleepAndReclaim(id);
      const [first] = fake.snapshots.keys();
      await call("POST", `/sandboxes/${id}/resume`);
      await call("GET", `/sandboxes/${id}`);
      await adapter.settle();
      await sleepAndReclaim(id);
      // The first snapshot was busy (sb-2 came from it) when the second was taken.
      expect(fake.snapshots.size).toBe(2);
      await call("POST", `/sandboxes/${id}/resume`);
      await call("GET", `/sandboxes/${id}`);
      await adapter.settle();
      await sleepAndReclaim(id);
      const left = [...fake.snapshots.values()];
      expect(left.map((s) => s.source_sandbox_id)).toEqual(["sb-2", "sb-3"]);
      expect(fake.snapshots.has(first)).toBe(false);
    });

    it("deletes a computer's snapshots with it, including one that only exists as a snapshot", async () => {
      await startWithSnapshots();
      const live = await createNamed("live-one");
      await call("POST", `/sandboxes/${live}/stop`);
      await adapter.settle();
      const gone = await createNamed("reclaimed-one");
      await sleepAndReclaim(gone);
      expect(fake.snapshots.size).toBe(2);

      expect((await call("DELETE", `/sandboxes/${live}`, { headers: { "x-ascii-confirm-delete": live } })).status).toBe(202);
      expect((await call("DELETE", `/sandboxes/${gone}`, { headers: { "x-ascii-confirm-delete": gone } })).status).toBe(202);
      await adapter.settle();
      expect(fake.snapshots.size).toBe(0);
      expect((await call("GET", `/sandboxes/${gone}`)).status).toBe(404);
      expect((await call("GET", "/sandboxes")).body.sandboxes).toEqual([]);
      expect((await call("DELETE", `/sandboxes/${gone}`, { headers: { "x-ascii-confirm-delete": gone } })).status).toBe(404);
    });

    it("snapshots a running computer shortly before its lifetime ends, once per lifetime", async () => {
      await startWithSnapshots({ snapshotLeadSeconds: 1800 });
      const id = await createNamed();
      const sandbox = fake.sandboxes.get("sb-1")!;
      sandbox.endAt = new Date(Date.now() + 3 * 3600_000).toISOString();
      await adapter.sweep();
      expect(fake.snapshots.size).toBe(0);
      sandbox.endAt = new Date(Date.now() + 10 * 60_000).toISOString();
      await adapter.sweep();
      await adapter.sweep();
      expect(fake.snapshots.size).toBe(1);
      expect([...fake.snapshots.values()][0].metadata).toEqual({ fluffybot: "1", boat_id: id, boat_name: "fluffybot-0123456789ab-bot-abcdef" });
      expect(sandbox.state).toBe("running");
      sandbox.endAt = new Date(Date.now() + 20 * 60_000).toISOString();
      await adapter.sweep();
      expect(fake.snapshots.size).toBe(1);
      expect(fake.callsTo("POST", /^\/snapshots$/)).toHaveLength(2);
    });

    it("leaves stop and resume alone when snapshots are off", async () => {
      await start({ snapshots: false });
      const id = await createNamed();
      await call("POST", `/sandboxes/${id}/stop`);
      await adapter.settle();
      fake.reclaim("sb-1");
      expect(fake.callsTo("POST", /^\/snapshots$/)).toHaveLength(0);
      expect(fake.callsTo("GET", /^\/snapshots$/)).toHaveLength(0);
      expect((await call("GET", `/sandboxes/${id}`)).status).toBe(404);
      expect(adapter.snapshotsOn).toBe(false);
    });
  });
});
