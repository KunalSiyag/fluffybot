// The strongest check of the Boat contract: the server's own Boat functions (server/boat.ts), pointed at the adapter via
// FLUFFYBOT_BOAT_API, drive a fake instabox through a whole computer lifecycle.
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { startInstaboxAdapter } from "./adapter.ts";
import { InstaboxClient } from "./client.ts";
import { createFakeInstabox, FAKE_INSTABOX_BASE } from "./fake-instabox.ts";

const TOKEN = "boat_fluffybot-contract-token-0123456789";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

describe("server/boat.ts against the instabox adapter", () => {
  const fake = createFakeInstabox({ maxMachines: 1 });
  const displays: string[] = [];
  let server: Server;
  let boat: typeof import("../boat.ts");
  const cfg = { box: { token: TOKEN } };
  const botId = "contract-bot-1";
  let boxId = "";

  beforeAll(async () => {
    fake.exec = (cmd, envs) => {
      displays.push(envs.DISPLAY ?? "");
      if (cmd.includes("scrot")) {
        const path = /f='([^']+)'/.exec(cmd)?.[1] ?? "/tmp/fluffybot-panel.jpg";
        for (const machine of fake.machines.values()) fake.files.set(`${machine.id}:${path}`, JPEG);
        return { exitCode: 0, stdout: "captured\n" };
      }
      if (cmd.includes("exit 3")) return { exitCode: 3, stderr: "three\n" };
      return { exitCode: 0, stdout: "hello\n" };
    };
    const client = new InstaboxClient({ apiKey: fake.apiKey, baseUrl: FAKE_INSTABOX_BASE, fetch: fake.fetch });
    const started = await startInstaboxAdapter({ client, token: TOKEN, port: 0, pollIntervalMs: 5 });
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

  it("provisions a named computer with a desktop link that takes input", async () => {
    const provisioned = await boat.provisionBoat(cfg, botId, "Contract Bot");
    boxId = provisioned.boxId;
    expect(provisioned).toMatchObject({ reused: false, state: "ready" });
    expect(provisioned.boxId).toMatch(/^bx_/);
    const [machine] = fake.machines.values();
    expect(provisioned.joinUrl).toBe(`https://dashboard.instabox.fake/desktop/${machine.id}#control`);
    expect(provisioned.machineName).toBe(await boat.boatNameFor(botId));
    const [create] = fake.callsTo("POST", /^\/v1\/machines$/);
    expect(create.body).toEqual({
      name: `fluffybot-${boxId.slice(3)}`,
      metadata: { fluffybot: "1", boat_id: boxId, boat_name: provisioned.machineName },
      vault: false,
      secrets: [],
    });
    expect(machine.desktop.running).toBe(true);

    const again = await boat.provisionBoat(cfg, botId, "Contract Bot");
    expect(again).toMatchObject({ boxId, reused: true });
    expect(fake.callsTo("POST", /^\/v1\/machines$/)).toHaveLength(1);
    await expect(boat.boatStatus(cfg, botId)).resolves.toMatchObject({ configured: true, box: { boxId, state: "ready", desktopAvailable: true } });
  });

  it("runs commands on the desktop's display and the owner console", async () => {
    await expect(boat.runCommand(cfg, boxId, "echo hello")).resolves.toEqual({ ok: true, exitCode: 0, stdout: "hello\n", stderr: "" });
    await expect(boat.runCommand(cfg, boxId, "exit 3")).resolves.toEqual({ ok: false, exitCode: 3, stdout: "", stderr: "three\n" });
    await expect(boat.execOnBoat(cfg, botId, "echo hello")).resolves.toMatchObject({ exitCode: 0, stdout: "hello\n" });
    const wrapped = fake.callsTo("POST", /\/exec$/).at(-1)?.body as { cmd: string };
    expect(wrapped.cmd).toContain("exec env -i");
    expect(new Set(displays)).toEqual(new Set([":1"]));
  });

  it("captures a screen frame through the files endpoint", async () => {
    const shot = await boat.screenshotBoat(cfg, botId);
    expect(shot).toEqual({ png: JPEG.toString("base64"), format: "jpeg" });
    expect(fake.callsTo("GET", /\/files\/content$/).at(-1)?.query.get("path")).toBe("/tmp/fluffybot-panel.jpg");
  });

  it("sleeps to a suspended machine and wakes it on the next ready", async () => {
    await expect(boat.sleepBoat(cfg, botId)).resolves.toEqual({ ok: true });
    expect(fake.callsTo("POST", /\/suspend$/)).toHaveLength(1);
    await expect(boat.boatStatus(cfg, botId)).resolves.toMatchObject({ box: { boxId, state: "archived" } });
    const ready = await boat.readyBoat(cfg, botId, 15_000);
    expect(ready).toMatchObject({ id: boxId, state: "ready" });
    expect(fake.callsTo("POST", /\/resume$/)).toHaveLength(1);
  }, 20_000);

  it("tells the person what the plan refuses when a second computer would not fit", async () => {
    await expect(boat.provisionBoat(cfg, "contract-bot-2", "Second Bot")).rejects.toThrow(/your plan allows 1 sandbox/);
    expect(fake.machines.size).toBe(1);
  });

  it("lists and deletes the managed computer through a deletion operation", async () => {
    const owners = [{ botId, name: "Contract Bot", inUse: false }];
    const inventory = await boat.listManagedBoats(cfg, owners);
    expect(inventory).toMatchObject({ configured: true, available: true });
    expect(inventory.instances).toEqual([expect.objectContaining({ boxId, ownerBotId: botId, state: "ready", orphaned: false })]);

    const name = inventory.instances[0].name;
    await expect(boat.deleteManagedBoat(cfg, owners, boxId, name)).resolves.toEqual({ ok: true });
    const [remove] = fake.callsTo("DELETE", /^\/v1\/machines\/m_/);
    expect(remove.headers.get("x-confirm-delete")).toBe(remove.path.split("/").at(-1));
    await expect(boat.findBoat(cfg, botId)).resolves.toBeNull();
    expect((await boat.listManagedBoats(cfg, owners)).instances).toEqual([]);
  });
});
