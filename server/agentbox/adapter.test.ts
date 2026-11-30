import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startAdapter } from "./adapter.ts";
import { boatStateFor } from "./adapter-boat.ts";
import type { AdapterOptions } from "./adapter-options.ts";
import { AgentboxClient } from "./client.ts";
import { createFakeAgentbox, FAKE_AGENTBOX_BASE, type FakeAgentbox } from "./fake-agentbox.ts";
import { withLegacySandboxCommand } from "../sandbox-commands.ts";

const TOKEN = "adapter-test-token-0123456789";

describe("Agentbox adapter (Boat API over Agentbox)", () => {
  let fake: FakeAgentbox;
  let server: Server;
  let base: string;
  let adapter: Awaited<ReturnType<typeof startAdapter>>["adapter"];
  const logs: string[] = [];

  async function start(overrides: Partial<AdapterOptions> = {}) {
    const client = new AgentboxClient({ apiKey: fake.apiKey, baseUrl: FAKE_AGENTBOX_BASE, fetch: fake.fetch, sleep: async () => {} });
    const started = await startAdapter({
      client,
      token: TOKEN,
      agent: fake.slug,
      port: 0,
      pollIntervalMs: 5,
      log: (line) => logs.push(line),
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
    const created = await call("POST", "/sandboxes", { body: { ttlSeconds: 28_800, noEnv: true }, headers: { "idempotency-key": crypto.randomUUID() } });
    expect(created.status).toBe(202);
    const id = created.body.sandbox.id as string;
    const named = await call("PATCH", `/sandboxes/${id}`, { body: { name } });
    expect(named.status).toBe(200);
    // The launch answers `pending`; the first read settles it to `running` in the fake.
    await call("GET", `/sandboxes/${id}`);
    return id;
  }

  beforeEach(() => {
    fake = createFakeAgentbox();
    logs.length = 0;
  });

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("refuses requests without the adapter token and never reaches Agentbox", async () => {
    await start();
    expect((await call("GET", "/sandboxes?limit=1", { token: null })).status).toBe(401);
    const wrong = await call("GET", "/sandboxes?limit=1", { token: "nope" });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect((await call("POST", "/sandboxes", { token: "x".repeat(40), body: {} })).status).toBe(401);
    expect(fake.calls).toHaveLength(0);
    expect(logs.join("\n")).not.toContain(TOKEN);
    expect(logs.join("\n")).not.toContain(fake.apiKey);
  });

  it("creates on POST, launches on PATCH with Boat identity in metadata, and reports ready", async () => {
    fake.launchSettleAfter = 1;
    await start({ instanceType: "gmi.sandbox.medium" });
    const key = crypto.randomUUID();
    const created = await call("POST", "/sandboxes", { body: { ttlSeconds: 28_800, noEnv: true }, headers: { "idempotency-key": key } });
    expect(created.status).toBe(202);
    const id = created.body.sandbox.id;
    expect(id).toMatch(/^bx_[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
    expect(created.body.sandbox.state).toBe("provisioning");
    expect(fake.callsTo("POST", /\/tasks$/)).toHaveLength(0);

    const again = await call("POST", "/sandboxes", { body: { ttlSeconds: 28_800, noEnv: true }, headers: { "idempotency-key": key } });
    expect(again.body.sandbox.id).toBe(id);

    const name = "fluffybot-0123456789ab-bot-abcdef";
    expect((await call("PATCH", `/sandboxes/${id}`, { body: { name } })).status).toBe(200);
    const [launch] = fake.callsTo("POST", /^\/deployments\/fluffybot-desktop\/tasks$/);
    expect(launch.body).toMatchObject({
      idc_name: "us-central-iowa16",
      instance_type: "gmi.sandbox.medium",
      template_id: "dep-1",
      metadata: { fluffybot: "1", boat_id: id, boat_name: name },
    });
    expect(launch.body).not.toHaveProperty("timeout_seconds");
    expect(launch.body).not.toHaveProperty("env");

    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toMatchObject({ id, name, state: "provisioning" });
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox).toMatchObject({ id, name, state: "ready", desktopAvailable: true });

    const listed = await call("GET", "/sandboxes?limit=200");
    expect(listed.body).toMatchObject({ ok: true, sandboxes: [{ id, name, state: "ready" }], pageInfo: { nextCursor: null } });
    const marks = fake.callsTo("GET", /^\/tasks$/).slice(-2).map((listing) => listing.query);
    expect(marks[0]).toMatchObject({ "metadata[fluffybot]": "1" });
    expect(marks[1]).toMatchObject({ "metadata[dotbox]": "1" });

    expect((await call("PATCH", `/sandboxes/${id}`, { body: { name: "other" } })).status).toBe(409);
  });

  it("rebuilds the Boat id map from Agentbox metadata after a restart", async () => {
    await start();
    const id = await createNamed();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await start();
    const got = await call("GET", `/sandboxes/${id}`);
    expect(got.body.sandbox).toMatchObject({ id, state: "ready" });
    expect(fake.callsTo("GET", /^\/tasks$/).at(-1)?.query).toMatchObject({ "metadata[boat_id]": id });
  });

  it("runs a short command synchronously in Boat's shape", async () => {
    fake.exec = (command) => ({ exit_code: command.includes("fail") ? 3 : 0, stdout: `ran ${command}`, stderr: "warn" });
    await start();
    const id = await createNamed();
    const ok = await call("POST", `/sandboxes/${id}/commands`, { body: { command: "echo hi" } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ exitCode: 0, stdout: "ran echo hi", stderr: "warn" });
    const failed = await call("POST", `/sandboxes/${id}/commands`, { body: { command: "fail" } });
    expect(failed.body.exitCode).toBe(3);
    const [execute] = fake.callsTo("POST", /\/executions$/);
    expect(execute.body).toMatchObject({ command: "echo hi", wait: true, wait_timeout_seconds: 25 });
    expect(fake.callsTo("GET", /\/executions\//)).toHaveLength(0);
  });

  it("polls a command that outlives the 25 s synchronous wait", async () => {
    fake.exec = () => ({ polls: 3, exit_code: 0, stdout: "slow done" });
    await start();
    const id = await createNamed();
    const res = await call("POST", `/sandboxes/${id}/commands`, { body: { command: "sleep 60" } });
    expect(res.body).toMatchObject({ exitCode: 0, stdout: "slow done" });
    expect(fake.callsTo("GET", /\/executions\/exec-\d+$/).length).toBe(4);
  });

  it("cancels a command past the adapter's limit and reports a timeout", async () => {
    fake.exec = () => ({ hang: true });
    await start({ commandMaxMs: 60 });
    const id = await createNamed();
    const res = await call("POST", `/sandboxes/${id}/commands`, { body: { command: "sleep infinity" } });
    expect(res.body).toMatchObject({ exitCode: 124, status: "timed_out" });
    expect(res.body.stderr).toMatch(/timed out/);
    expect(fake.callsTo("POST", /\/executions\/exec-\d+\/cancel$/)).toHaveLength(1);
  });

  it("cancels the execution when the caller hangs up", async () => {
    fake.exec = () => ({ hang: true });
    await start();
    const id = await createNamed();
    await expect(fetch(`${base}/sandboxes/${id}/commands`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ command: "sleep infinity" }),
      signal: AbortSignal.timeout(150),
    })).rejects.toThrow();
    await expect.poll(() => fake.callsTo("POST", /\/cancel$/).length, { timeout: 3_000 }).toBe(1);
  });

  it("maps stop to pause, pause states to archiving/archived, and resume back to ready after the resume command", async () => {
    fake.pauseSettleAfter = 1;
    fake.resumeSettleAfter = 1;
    const commands: string[] = [];
    fake.exec = (command) => {
      commands.push(command);
      return { exit_code: 0 };
    };
    await start({ resumeCommand: "/usr/local/bin/fluffybot-start" });
    const id = await createNamed();
    expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
    expect(fake.callsTo("POST", /\/pause$/)).toHaveLength(1);
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archiving");
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archived");
    expect((await call("GET", "/sandboxes")).body.sandboxes[0].state).toBe("archived");
    // Stopping a sleeping computer again is not an error.
    expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
    expect((await call("POST", `/sandboxes/${id}/desktop?vnc=1`)).status).toBe(409);

    expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(200);
    expect(fake.callsTo("POST", /\/resume$/)).toHaveLength(1);
    // A second wake races the first: Boat's 409, which the server ignores.
    expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(409);
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("provisioning");
    // Running, but the resume command (a cold start skips the start command) has to finish first.
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("provisioning");
    await adapter.settle();
    expect(commands).toContain(withLegacySandboxCommand("/usr/local/bin/fluffybot-start"));
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("ready");
  });

  it("deletes with Boat's confirmation header and a completed deletion operation", async () => {
    await start();
    const id = await createNamed();
    expect((await call("DELETE", `/sandboxes/${id}`)).status).toBe(400);
    expect(fake.callsTo("DELETE", /^\/tasks\//)).toHaveLength(0);

    const removed = await call("DELETE", `/sandboxes/${id}`, { headers: { "x-ascii-confirm-delete": id } });
    expect(removed.status).toBe(202);
    expect(removed.body.operation).toMatchObject({ kind: "sandbox", targetId: id, status: "completed" });
    expect(removed.body.operation.id).toMatch(/^bdop_[a-f0-9]{32}$/);
    expect(fake.callsTo("DELETE", /^\/tasks\/task-1$/)).toHaveLength(1);

    const operation = await call("GET", `/deletion-operations/${removed.body.operation.id}`);
    expect(operation.body).toMatchObject({ ok: true, operation: { id: removed.body.operation.id, status: "completed" } });
    expect((await call("GET", `/deletion-operations/bdop_${"0".repeat(32)}`)).status).toBe(404);
    expect((await call("GET", `/sandboxes/${id}`)).status).toBe(404);
    expect((await call("GET", "/sandboxes")).body.sandboxes).toEqual([]);
    expect((await call("DELETE", `/sandboxes/${id}`, { headers: { "x-ascii-confirm-delete": id } })).status).toBe(404);
  });

  it("forgets a created computer that was never named", async () => {
    let clock = 1_000;
    await start({ now: () => clock, pendingTtlMs: 500 });
    const created = await call("POST", "/sandboxes", { body: {} });
    const id = created.body.sandbox.id;
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("provisioning");
    clock += 1_000;
    expect((await call("GET", `/sandboxes/${id}`)).status).toBe(404);
    expect(fake.callsTo("POST", /\/tasks$/)).toHaveLength(0);
  });

  it("hands out the noVNC link on the sandbox endpoint once it is running", async () => {
    fake.launchSettleAfter = 2;
    await start();
    const id = await createNamed();
    expect((await call("POST", `/sandboxes/${id}/desktop?vnc=1`)).body).toEqual({ ok: true, provisioning: true });
    const desktop = await call("POST", `/sandboxes/${id}/desktop?vnc=1`);
    expect(desktop.body.desktopUrl).toBe("https://task-1.sandbox.fake/vnc.html?autoconnect=1&resize=scale");
    expect((await call("POST", `/sandboxes/${id}/desktop`)).body.desktopUrl).toBe(desktop.body.desktopUrl);
  });

  it("builds the desktop link from a configured template", async () => {
    await start({ desktopUrlTemplate: "https://{port}-{host}/vnc.html?autoconnect=1&resize=scale&id={id}" });
    const id = await createNamed();
    const desktop = await call("POST", `/sandboxes/${id}/desktop?vnc=1`);
    expect(desktop.body.desktopUrl).toBe(`https://6080-task-1.sandbox.fake/vnc.html?autoconnect=1&resize=scale&id=${id}`);
  });

  it("serves files as raw artifacts and base64, and writes them back", async () => {
    await start();
    const id = await createNamed();
    fake.files.set("task-1:/tmp/fluffybot-panel.jpg", Buffer.from([0xff, 0xd8, 0xff, 0x00]));
    const raw = await fetch(`${base}/sandboxes/${id}/artifacts?path=${encodeURIComponent("/tmp/fluffybot-panel.jpg")}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(raw.status).toBe(200);
    expect([...new Uint8Array(await raw.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0x00]);
    const encoded = await call("GET", `/sandboxes/${id}/files?path=${encodeURIComponent("/tmp/fluffybot-panel.jpg")}&encoding=base64`);
    expect(encoded.body.content).toBe(Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64"));
    expect((await call("GET", `/sandboxes/${id}/files?path=relative.txt`)).status).toBe(400);
    expect((await call("GET", `/sandboxes/${id}/files?path=${encodeURIComponent("/a/../etc/passwd")}`)).status).toBe(400);
    expect((await call("GET", `/sandboxes/${id}/artifacts?path=${encodeURIComponent("/missing")}`)).status).toBe(404);

    const written = await call("PUT", `/sandboxes/${id}/files?path=${encodeURIComponent("/root/note.txt")}`, { body: { content: "hello\n" } });
    expect(written.status).toBe(200);
    expect(fake.files.get("task-1:/root/note.txt")?.toString()).toBe("hello\n");
  });

  it("reports Agentbox outages and key problems as provider faults, not as a bad Boat token", async () => {
    await start();
    fake.failNext("GET /tasks", 503, 503, 503, 503, 503);
    const outage = await call("GET", "/sandboxes?limit=1");
    expect(outage.status).toBe(502);
    const restarted = new AgentboxClient({ apiKey: "wrong", baseUrl: FAKE_AGENTBOX_BASE, fetch: fake.fetch, sleep: async () => {} });
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const started = await startAdapter({ client: restarted, token: TOKEN, agent: fake.slug, port: 0 });
    server = started.server;
    base = started.url;
    const rejected = await call("GET", "/sandboxes?limit=1");
    expect(rejected.status).toBe(502);
    expect(rejected.body.error.code).toBe("agentbox_auth");
  });

  it("maps every Agentbox status to a Boat state", () => {
    expect(boatStateFor("pending")).toBe("provisioning");
    expect(boatStateFor("creating")).toBe("provisioning");
    expect(boatStateFor("running")).toBe("ready");
    expect(boatStateFor("pausing")).toBe("archiving");
    expect(boatStateFor("paused")).toBe("archived");
    expect(boatStateFor("resuming")).toBe("provisioning");
    expect(boatStateFor("error")).toBe("error");
    expect(boatStateFor("stopped")).toBeNull();
    expect(boatStateFor("deleted")).toBeNull();
  });
});
