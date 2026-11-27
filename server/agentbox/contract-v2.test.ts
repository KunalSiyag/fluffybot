// The strongest check of the Boat contract over Sandbox v2: the server's own Boat functions
// (server/boat.ts), pointed at the adapter via FLUFFYBOT_BOAT_API, drive a fake v2 control and data plane
// through a whole computer lifecycle.
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { startAdapter } from "./adapter.ts";
import { AgentboxV2Client } from "./client-v2.ts";
import { createFakeAgentboxV2, FAKE_V2_BASE, FAKE_V2_DOMAIN } from "./fake-agentbox-v2.ts";

const TOKEN = "boat_fluffybot-contract-token-0123456789";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

describe("server/boat.ts against the Agentbox adapter on Sandbox v2", () => {
  const fake = createFakeAgentboxV2();
  let server: Server;
  let boat: typeof import("../boat.ts");
  const cfg = { box: { token: TOKEN } };
  const botId = "contract-bot-v2";
  let boxId = "";

  beforeAll(async () => {
    fake.exec = (command) => {
      if (command.includes("scrot")) {
        const path = /f='([^']+)'/.exec(command)?.[1] ?? "/tmp/fluffybot-panel.jpg";
        for (const sandbox of fake.sandboxes.values()) fake.files.set(`${sandbox.id}:${path}`, JPEG);
        return { exit_code: 0, stdout: "captured\n" };
      }
      if (command.includes("slow-job")) return { polls: 2, exit_code: 0, stdout: "slow ok\n" };
      if (command.includes("pgrep")) return { exit_code: 0 };
      return { exit_code: 0, stdout: "hello\n" };
    };
    const client = new AgentboxV2Client({ apiKey: fake.apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {} });
    const started = await startAdapter({ client, token: TOKEN, agent: fake.templateName, port: 0, pollIntervalMs: 5 });
    server = started.server;
    vi.stubEnv("FLUFFYBOT_BOAT_API", `${started.url}/api/v1`);
    vi.stubEnv("FLUFFYBOT_CLOUD_BOAT_TOKEN", undefined);
    vi.stubEnv("FLUFFYBOT_CLOUD_BOAT_URL", undefined);
    vi.resetModules();
    boat = await import("../boat.ts");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("accepts the adapter token in Settings and rejects any other", async () => {
    await expect(boat.verifyToken(TOKEN)).resolves.toEqual({ ok: true });
    await expect(boat.verifyToken("boat_wrong")).resolves.toMatchObject({ ok: false, rejected: true });
  });

  it("provisions a named computer with a v2 per-port noVNC link", async () => {
    const provisioned = await boat.provisionBoat(cfg, botId, "Contract Bot");
    boxId = provisioned.boxId;
    expect(provisioned).toMatchObject({ reused: false, state: "ready" });
    expect(provisioned.boxId).toMatch(/^bx_/);
    expect(provisioned.joinUrl).toBe(`https://6080-i00000000000000000001.${FAKE_V2_DOMAIN}/vnc.html?autoconnect=1&resize=scale`);
    expect(provisioned.machineName).toBe(await boat.boatNameFor(botId));
    const [launch] = fake.callsTo("POST", /^\/sandboxes$/);
    expect(launch.body).toMatchObject({
      template_id: fake.template.id,
      metadata: { fluffybot: "1", boat_id: boxId, boat_name: provisioned.machineName },
      auto_pause: true,
      secure: false,
    });
    expect(launch.idempotencyKey).toBe(`fluffybot-launch-${boxId}`);

    const again = await boat.provisionBoat(cfg, botId, "Contract Bot");
    expect(again).toMatchObject({ boxId, reused: true });
    expect(fake.callsTo("POST", /^\/sandboxes$/)).toHaveLength(1);
    await expect(boat.boatStatus(cfg, botId)).resolves.toMatchObject({ configured: true, box: { boxId, state: "ready", desktopAvailable: true } });
  });

  it("runs short and long commands and the owner console on the data plane", async () => {
    await expect(boat.runCommand(cfg, boxId, "echo hello")).resolves.toEqual({ ok: true, exitCode: 0, stdout: "hello\n", stderr: "" });
    await expect(boat.runCommand(cfg, boxId, "slow-job")).resolves.toMatchObject({ ok: true, stdout: "slow ok\n" });
    await expect(boat.execOnBoat(cfg, botId, "echo hello")).resolves.toMatchObject({ exitCode: 0, stdout: "hello\n" });
    const execs = fake.callsTo("POST", /^\/executions$/);
    const wrapped = execs.at(-1)?.body as { parameters: { command: string } };
    expect(wrapped.parameters.command).toContain("exec env -i");
    expect(execs.every((call) => call.accessToken === fake.sandboxes.get("sb-1")?.token)).toBe(true);
  });

  it("captures a screen frame through the artifacts endpoint", async () => {
    const shot = await boat.screenshotBoat(cfg, botId);
    expect(shot).toEqual({ png: JPEG.toString("base64"), format: "jpeg" });
    expect(fake.callsTo("GET", /^\/files$/).at(-1)?.query.path).toBe("/tmp/fluffybot-panel.jpg");
  });

  it("sleeps to a paused sandbox and wakes it on the next ready", async () => {
    await expect(boat.sleepBoat(cfg, botId)).resolves.toEqual({ ok: true });
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/pause$/)).toHaveLength(1);
    await expect(boat.boatStatus(cfg, botId)).resolves.toMatchObject({ box: { boxId, state: "archived" } });
    const ready = await boat.readyBoat(cfg, botId, 15_000);
    expect(ready).toMatchObject({ id: boxId, state: "ready" });
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/resume$/)).toHaveLength(1);
  }, 20_000);

  it("lists and deletes the managed computer through a deletion operation", async () => {
    const owners = [{ botId, name: "Contract Bot", inUse: false }];
    const inventory = await boat.listManagedBoats(cfg, owners);
    expect(inventory).toMatchObject({ configured: true, available: true });
    expect(inventory.instances).toEqual([expect.objectContaining({ boxId, ownerBotId: botId, state: "ready", orphaned: false })]);

    const name = inventory.instances[0].name;
    await expect(boat.deleteManagedBoat(cfg, owners, boxId, name)).resolves.toEqual({ ok: true });
    expect(fake.sandboxes.get("sb-1")?.state).toBe("deleted");
    await expect(boat.findBoat(cfg, botId)).resolves.toBeNull();
    expect((await boat.listManagedBoats(cfg, owners)).instances).toEqual([]);
  });
});

describe("server/boat.ts keeping a v2 computer's disk in a snapshot", () => {
  const fake = createFakeAgentboxV2();
  let server: Server;
  let adapter: Awaited<ReturnType<typeof startAdapter>>["adapter"];
  let boat: typeof import("../boat.ts");
  const cfg = { box: { token: TOKEN } };
  const botId = "contract-bot-snap";

  beforeAll(async () => {
    fake.exec = (command) => (command.includes("cat /root/kept") ? { exit_code: 0, stdout: "kept\n" } : { exit_code: 0 });
    const client = new AgentboxV2Client({ apiKey: fake.apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {} });
    const started = await startAdapter({
      client, token: TOKEN, agent: fake.templateName, port: 0, pollIntervalMs: 5,
      snapshots: true, resumeCommand: "/usr/local/bin/fluffybot-desktop-start",
    });
    server = started.server;
    adapter = started.adapter;
    vi.stubEnv("FLUFFYBOT_BOAT_API", `${started.url}/api/v1`);
    vi.stubEnv("FLUFFYBOT_CLOUD_BOAT_TOKEN", undefined);
    vi.stubEnv("FLUFFYBOT_CLOUD_BOAT_URL", undefined);
    vi.resetModules();
    boat = await import("../boat.ts");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("wakes a computer GMI reclaimed from its snapshot under the same box id", async () => {
    const { boxId } = await boat.provisionBoat(cfg, botId, "Snapshot Bot");
    await expect(boat.sleepBoat(cfg, botId)).resolves.toEqual({ ok: true });
    await adapter.settle();
    expect(fake.snapshots.size).toBe(1);
    fake.reclaim("sb-1");

    await expect(boat.findBoat(cfg, botId)).resolves.toMatchObject({ id: boxId, state: "archived" });
    await expect(boat.boatStatus(cfg, botId)).resolves.toMatchObject({ box: { boxId, state: "archived" } });
    const ready = await boat.readyBoat(cfg, botId, 15_000);
    expect(ready).toMatchObject({ id: boxId, state: "ready" });
    expect(fake.callsTo("POST", /^\/sandboxes$/).at(-1)?.body).toMatchObject({ snapshot_id: [...fake.snapshots.keys()][0] });
    expect(fake.sandboxes.get("sb-2")?.state).toBe("running");

    const owners = [{ botId, name: "Snapshot Bot", inUse: false }];
    const name = (await boat.listManagedBoats(cfg, owners)).instances[0].name;
    await expect(boat.deleteManagedBoat(cfg, owners, boxId, name)).resolves.toEqual({ ok: true });
    await adapter.settle();
    expect(fake.snapshots.size).toBe(0);
    await expect(boat.findBoat(cfg, botId)).resolves.toBeNull();
  }, 30_000);
});
