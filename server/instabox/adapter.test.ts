import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { boatStateForMachine, type InstaboxAdapterOptions, startInstaboxAdapter } from "./adapter.ts";
import { InstaboxClient } from "./client.ts";
import { createFakeInstabox, FAKE_INSTABOX_BASE } from "./fake-instabox.ts";

const TOKEN = "adapter-test-token-0123456789";

describe("instabox adapter (Boat API over instabox)", () => {
  let fake: ReturnType<typeof createFakeInstabox>;
  let servers: Server[] = [];
  let base: string;
  let adapter: Awaited<ReturnType<typeof startInstaboxAdapter>>["adapter"];
  const logs: string[] = [];

  async function start(overrides: Partial<InstaboxAdapterOptions> = {}, apiKey = fake.apiKey) {
    const client = new InstaboxClient({ apiKey, baseUrl: FAKE_INSTABOX_BASE, fetch: fake.fetch });
    const started = await startInstaboxAdapter({ client, token: TOKEN, port: 0, pollIntervalMs: 5, log: (line) => logs.push(line), ...overrides });
    servers.push(started.server);
    base = `${started.url}/api/v1`;
    adapter = started.adapter;
  }

  const call = async (method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; token?: string | null } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", ...init.headers };
    if (init.token !== null) headers.authorization = `Bearer ${init.token ?? TOKEN}`;
    const res = await fetch(`${base}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    const text = await res.text();
    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
    }
    return { status: res.status, body, headers: res.headers };
  };

  async function createNamed(name = "fluffybot-0123456789ab-bot-abcdef") {
    const created = await call("POST", "/sandboxes", { body: { ttlSeconds: 28_800, noEnv: true }, headers: { "idempotency-key": crypto.randomUUID() } });
    expect(created.status).toBe(202);
    const id = created.body.sandbox.id as string;
    expect((await call("PATCH", `/sandboxes/${id}`, { body: { name } })).status).toBe(200);
    return id;
  }

  async function ready(id: string) {
    for (let i = 0; i < 20; i += 1) {
      const got = await call("GET", `/sandboxes/${id}`);
      if (got.body.sandbox?.state === "ready") return got.body.sandbox;
      await adapter.settle();
    }
    throw new Error(`${id} never became ready`);
  }

  const machineOf = (id: string) => [...fake.machines.values()].find((machine) => machine.metadata.boat_id === id)!;

  beforeEach(() => {
    fake = createFakeInstabox();
    logs.length = 0;
  });

  afterEach(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    servers = [];
  });

  it("maps instabox states onto Boat's", () => {
    expect(boatStateForMachine({ state: "running", runtime: { ready: true } })).toBe("ready");
    expect(boatStateForMachine({ state: "running", runtime: { ready: false } })).toBe("provisioning");
    expect(boatStateForMachine({ state: "running", runtime: { ready: true, hostUnreachable: true } })).toBe("provisioning");
    expect(boatStateForMachine({ state: "creating" })).toBe("provisioning");
    expect(boatStateForMachine({ state: "suspending" })).toBe("archiving");
    expect(boatStateForMachine({ state: "suspended" })).toBe("archived");
    expect(boatStateForMachine({ state: "stopped" })).toBe("archived");
    expect(boatStateForMachine({ state: "error" })).toBe("error");
    expect(boatStateForMachine({ state: "deleting" })).toBeNull();
  });

  it("refuses any token but its own", async () => {
    await start();
    expect((await call("GET", "/sandboxes?limit=1", { token: "nope" })).status).toBe(401);
    expect((await call("GET", "/sandboxes?limit=1", { token: null })).status).toBe(401);
    expect((await call("GET", "/sandboxes?limit=1")).status).toBe(200);
  });

  it("creates the machine only once the server names it, with an idempotency key per computer", async () => {
    await start();
    const created = await call("POST", "/sandboxes", { body: {}, headers: { "idempotency-key": "k1" } });
    expect(created.body.sandbox).toMatchObject({ state: "provisioning" });
    const id = created.body.sandbox.id;
    expect((await call("POST", "/sandboxes", { body: {}, headers: { "idempotency-key": "k1" } })).body.sandbox.id).toBe(id);
    expect(fake.machines.size).toBe(0);
    expect((await call("POST", `/sandboxes/${id}/commands`, { body: { command: "true" } })).status).toBe(409);

    await call("PATCH", `/sandboxes/${id}`, { body: { name: "Bot computer" } });
    const [create] = fake.callsTo("POST", /^\/v1\/machines$/);
    expect(create.headers.get("idempotency-key")).toBe(`fluffybot-create-${id}`);
    expect(machineOf(id).name).toBe(`fluffybot-${id.slice(3)}`);
    expect(await ready(id)).toMatchObject({ id, name: "Bot computer", desktopAvailable: true });
  });

  it("renames a computer by rewriting its metadata", async () => {
    await start();
    const id = await createNamed("first");
    expect((await call("PATCH", `/sandboxes/${id}`, { body: { name: "second" } })).status).toBe(200);
    expect(machineOf(id).metadata).toEqual({ fluffybot: "1", boat_id: id, boat_name: "second" });
    expect((await call("PATCH", `/sandboxes/${id}`, { body: { name: "bad\nname" } })).status).toBe(400);
  });

  it("finds its computers again after a restart, from their metadata", async () => {
    await start();
    const id = await createNamed("kept");
    await ready(id);
    await start();
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toMatchObject({ id, name: "kept", state: "ready" });
    const listed = await call("GET", "/sandboxes?limit=200");
    expect(listed.body).toMatchObject({ ok: true, sandboxes: [{ id, name: "kept", state: "ready" }], pageInfo: { nextCursor: null } });
    fake.machines.set("m_other", { ...machineOf(id), id: "m_other", name: "someone-else", metadata: { owner: "x" } });
    expect((await call("GET", "/sandboxes?limit=200")).body.sandboxes).toHaveLength(1);
  });

  it("pages the list with instabox's own cursor", async () => {
    await start();
    const ids = [await createNamed("a"), await createNamed("b"), await createNamed("c")];
    const first = await call("GET", "/sandboxes?limit=2");
    expect(first.body.sandboxes).toHaveLength(2);
    const second = await call("GET", `/sandboxes?limit=2&cursor=${first.body.pageInfo.nextCursor}`);
    expect(second.body).toMatchObject({ pageInfo: { nextCursor: null } });
    expect([...first.body.sandboxes, ...second.body.sandboxes].map((box: { id: string }) => box.id).sort()).toEqual(ids.sort());
  });

  it("runs the setup command once before the computer reads ready, even across a restart", async () => {
    const ran: string[] = [];
    fake.exec = (cmd) => {
      ran.push(cmd);
      return { exitCode: 0 };
    };
    await start({ setupCommand: "sudo apt-get install -y imagemagick" });
    const id = await createNamed("set-up");
    expect(machineOf(id).metadata.boat_setup).toBe("1");
    await start({ setupCommand: "sudo apt-get install -y imagemagick" });
    await ready(id);
    expect(ran).toEqual(["sudo apt-get install -y imagemagick"]);
    expect(machineOf(id).metadata).toEqual({ fluffybot: "1", boat_id: id, boat_name: "set-up" });
    expect(machineOf(id).desktop.running).toBe(true);
  });

  it("sleeps by suspending, counts a sleeping computer as stopped, and wakes a stopped one with start", async () => {
    await start();
    const id = await createNamed();
    await ready(id);
    expect((await call("POST", `/sandboxes/${id}/stop`)).body.sandbox.state).toBe("archiving");
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archived");
    expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
    expect(fake.callsTo("POST", /\/suspend$/)).toHaveLength(1);

    machineOf(id).state = "stopped";
    expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(200);
    expect(fake.callsTo("POST", /\/start$/)).toHaveLength(1);
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("provisioning");
    expect(await ready(id)).toMatchObject({ state: "ready" });
    expect(machineOf(id).desktop.running).toBe(true);
  });

  it("passes instabox's own reason when a free box is cooling down or the plan is full", async () => {
    await start();
    const id = await createNamed();
    await ready(id);
    await call("POST", `/sandboxes/${id}/stop`);
    machineOf(id).state = "suspended";
    machineOf(id).cooldownUntil = new Date(Date.now() + 600_000).toISOString();
    const woke = await call("POST", `/sandboxes/${id}/resume`);
    expect(woke.status).toBe(429);
    expect(woke.body.message).toMatch(/^instabox: this sandbox can start again at /);

    fake.maxMachines = 1;
    const created = await call("POST", "/sandboxes", { body: {} });
    const named = await call("PATCH", `/sandboxes/${created.body.sandbox.id}`, { body: { name: "second" } });
    expect(named).toMatchObject({ status: 402, body: { error: { code: "quota_exceeded" } } });
  });

  it("blames its own key, not the person's, when instabox refuses it", async () => {
    await start({}, "ibk_wrong-fake-key");
    const listed = await call("GET", "/sandboxes?limit=1");
    expect(listed).toMatchObject({ status: 502, body: { error: { code: "instabox_auth" } } });
  });

  it("runs commands with the desktop's display and reports timeouts as exit 124", async () => {
    const seen: Array<Record<string, string>> = [];
    fake.exec = (cmd, envs) => {
      seen.push(envs);
      return cmd === "sleep 999" ? { timedOut: true, stdout: "partial" } : { exitCode: 2, stderr: "no" };
    };
    await start({ display: ":5", commandMaxSeconds: 30 });
    const id = await createNamed();
    await ready(id);
    expect((await call("POST", `/sandboxes/${id}/commands`, { body: { command: "false" } })).body).toMatchObject({ exitCode: 2, stderr: "no", status: "failed" });
    const slow = await call("POST", `/sandboxes/${id}/commands`, { body: { command: "sleep 999" } });
    expect(slow.body).toMatchObject({ exitCode: 124, status: "timed_out", stdout: "partial", stderr: "command timed out after 30s" });
    expect(fake.callsTo("POST", /\/exec$/).at(-1)?.body).toMatchObject({ timeoutSeconds: 30 });
    expect(seen.at(-1)).toEqual({ DISPLAY: ":5" });
    expect((await call("POST", `/sandboxes/${id}/commands`, { body: { command: "" } })).status).toBe(400);
  });

  it("answers a command on a sleeping computer with 409", async () => {
    await start();
    const id = await createNamed();
    await ready(id);
    await call("POST", `/sandboxes/${id}/stop`);
    await call("GET", `/sandboxes/${id}`);
    expect((await call("POST", `/sandboxes/${id}/commands`, { body: { command: "true" } }))).toMatchObject({ status: 409, body: { error: { code: "sandbox_not_running" } } });
  });

  it("installs a missing desktop and links to it once it runs", async () => {
    fake.desktopInstalled = false;
    await start({ desktopViewOnly: true, desktopTtlSeconds: 120 });
    const id = await createNamed();
    await ready(id);
    machineOf(id).desktop = { installed: false, running: false };
    expect((await call("POST", `/sandboxes/${id}/desktop?vnc=1`)).body).toEqual({ ok: true, provisioning: true });
    const linked = await call("POST", `/sandboxes/${id}/desktop?vnc=1`);
    expect(linked.body).toEqual({ ok: true, desktopUrl: `https://dashboard.instabox.fake/desktop/${machineOf(id).id}#view`, vnc: true });
    expect(fake.callsTo("POST", /\/desktop\/stream$/).at(-1)?.body).toEqual({ viewOnly: true, ttlSeconds: 120 });

    await call("POST", `/sandboxes/${id}/stop`);
    expect((await call("POST", `/sandboxes/${id}/desktop?vnc=1`)).status).toBe(409);
  });

  it("reads and writes files, and refuses relative paths", async () => {
    await start();
    const id = await createNamed();
    await ready(id);
    const machine = machineOf(id);
    fake.files.set(`${machine.id}:/tmp/a.bin`, Buffer.from([1, 2, 3]));
    const artifact = await fetch(`${base}/sandboxes/${id}/artifacts?path=/tmp/a.bin`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(Buffer.from(await artifact.arrayBuffer())).toEqual(Buffer.from([1, 2, 3]));
    expect((await call("GET", `/sandboxes/${id}/files?path=/tmp/a.bin&encoding=base64`)).body).toMatchObject({ content: "AQID", size: 3 });
    expect((await call("GET", `/sandboxes/${id}/files?path=/tmp/none`)).status).toBe(404);
    expect((await call("PUT", `/sandboxes/${id}/files?path=/tmp/b.txt`, { body: { content: "hi" } })).status).toBe(200);
    expect(fake.files.get(`${machine.id}:/tmp/b.txt`)?.toString()).toBe("hi");
    expect(fake.callsTo("PUT", /\/files$/).at(-1)?.query.get("parents")).toBe("true");
    expect((await call("GET", `/sandboxes/${id}/files?path=tmp/a.bin`)).status).toBe(400);
    expect((await call("GET", `/sandboxes/${id}/files?path=/tmp/../etc/passwd`)).status).toBe(400);
  });

  it("deletes with instabox's confirmation header, and forgets a computer never named", async () => {
    await start();
    const id = await createNamed();
    expect((await call("DELETE", `/sandboxes/${id}`)).status).toBe(400);
    const removed = await call("DELETE", `/sandboxes/${id}`, { headers: { "x-ascii-confirm-delete": id } });
    expect(removed).toMatchObject({ status: 202, body: { operation: { targetId: id, status: "completed" } } });
    expect((await call("GET", `/deletion-operations/${removed.body.operation.id}`)).body.operation.status).toBe("completed");
    expect((await call("GET", `/sandboxes/${id}`)).status).toBe(404);

    const unnamed = (await call("POST", "/sandboxes", { body: {} })).body.sandbox.id;
    expect((await call("DELETE", `/sandboxes/${unnamed}`, { headers: { "x-ascii-confirm-delete": unnamed } })).status).toBe(202);
    expect(fake.callsTo("POST", /^\/v1\/machines$/)).toHaveLength(1);
  });

  it("treats a machine deleted behind its back as gone", async () => {
    await start();
    const id = await createNamed();
    await ready(id);
    fake.machines.clear();
    expect((await call("GET", `/sandboxes/${id}`)).status).toBe(404);
    expect((await call("DELETE", `/sandboxes/${id}`, { headers: { "x-ascii-confirm-delete": id } })).status).toBe(404);
  });
});
