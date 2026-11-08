// The Boat-facing adapter over the Sandbox v2 client: same routes as adapter.test.ts, exercising the
// v2 differences (port-URL desktop link, metadata PATCH renames, lifetime and auto_pause on launch).
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startAdapter, type AdapterOptions } from "./adapter.ts";
import { AgentboxV2Client } from "./client-v2.ts";
import { createFakeAgentboxV2, FAKE_V2_BASE, FAKE_V2_DOMAIN, type FakeAgentboxV2 } from "./fake-agentbox-v2.ts";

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

  async function createNamed(name = "ogb-0123456789ab-bot-abcdef") {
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
      metadata: { dotbox: "1", boat_id: id, boat_name: "ogb-0123456789ab-bot-abcdef" },
    });
    expect(create.idempotencyKey).toBe(`dotbox-launch-${id}`);
    const got = await call("GET", `/sandboxes/${id}`);
    expect(got.body.sandbox).toMatchObject({ id, name: "ogb-0123456789ab-bot-abcdef", state: "ready", desktopAvailable: true });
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
    expect(patch.body).toEqual({ metadata: { dotbox: "1", boat_id: id, boat_name: "new-name" } });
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
    await start({ resumeCommand: "/usr/local/bin/dotbox-desktop-start", timeoutSeconds: 3600 });
    const id = await createNamed();
    expect((await call("POST", `/sandboxes/${id}/stop`)).status).toBe(200);
    await call("GET", `/sandboxes/${id}`);
    expect((await call("GET", `/sandboxes/${id}`)).body.sandbox.state).toBe("archived");

    expect((await call("POST", `/sandboxes/${id}/resume`)).status).toBe(200);
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/resume$/)[0].body).toEqual({ timeout: 3600 });
    await call("GET", `/sandboxes/${id}`);
    await call("GET", `/sandboxes/${id}`); // running now, but the resume command has to finish first
    await adapter.settle();
    expect(commands).toContain("/usr/local/bin/dotbox-desktop-start");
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
});
