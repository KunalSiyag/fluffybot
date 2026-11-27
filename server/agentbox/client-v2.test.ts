import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { AgentboxError } from "./client.ts";
import { AgentboxV2Client, templateBody } from "./client-v2.ts";
import { createFakeAgentboxV2, FAKE_V2_BASE, FAKE_V2_DOMAIN } from "./fake-agentbox-v2.ts";

function setup() {
  const fake = createFakeAgentboxV2();
  const slept: number[] = [];
  const client = new AgentboxV2Client({
    apiKey: fake.apiKey,
    baseUrl: FAKE_V2_BASE,
    fetch: fake.fetch,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  return { fake, client, slept };
}

async function launched(fake: ReturnType<typeof createFakeAgentboxV2>, client: AgentboxV2Client, metadata: Record<string, string> = { fluffybot: "1" }) {
  const { taskId } = await client.launch(fake.templateName, { idcName: "us-central-iowa16", metadata });
  await client.getSandbox(taskId); // settles provisioning -> running in the fake
  return taskId;
}

describe("Agentbox v2 REST client", () => {
  it("resolves a template by name with the bearer key, and by id", async () => {
    const { fake, client } = setup();
    const byName = await client.getAgent(fake.templateName);
    expect(byName).toMatchObject({ id: fake.template.id, slug: fake.templateName, idc: "us-central-iowa16", template_build_status: "ready" });
    const [lookup] = fake.callsTo("GET", /^\/templates$/);
    expect(lookup.query).toMatchObject({ name: fake.templateName });
    expect(lookup.authorization).toBe(`Bearer ${fake.apiKey}`);
    const byId = await client.getAgent(fake.template.id);
    expect(byId.id).toBe(fake.template.id);
    expect(fake.callsTo("GET", new RegExp(`^/templates/${fake.template.id}$`))).toHaveLength(1);
    await expect(client.getAgent("missing")).rejects.toMatchObject({ status: 404 });
  });

  it("opens a shell session once GMI has created it, with the data-plane token, and closes it", async () => {
    const { fake, client, slept } = setup();
    const taskId = await launched(fake, client);
    fake.shellCreatingPolls = 2;
    const shell = await client.openShell(taskId);
    const sandbox = fake.sandboxes.get(taskId)!;
    expect(shell).toEqual({ url: `wss://${sandbox.sandbox_key}.${FAKE_V2_DOMAIN}/shell/connect`, token: sandbox.token });
    expect(fake.callsTo("POST", /^\/shell$/)).toHaveLength(3);
    expect(slept).toEqual([250, 250]);
    await client.closeShell(taskId);
    expect(fake.shellsClosed).toBe(1);
    expect(fake.callsTo("POST", /^\/shell\/control$/)[0].body).toEqual({ action: "close" });
  });

  it("launches with a lifetime, auto_pause and an Idempotency-Key derived from the Boat id", async () => {
    const { fake, client } = setup();
    const { taskId } = await client.launch(fake.templateName, {
      idcName: "us-central-iowa16",
      templateId: fake.template.id,
      metadata: { fluffybot: "1", boat_id: "bx_23456789", boat_name: "test" },
    });
    const [create] = fake.callsTo("POST", /^\/sandboxes$/);
    expect(create.body).toMatchObject({
      template_id: fake.template.id,
      idc_name: "us-central-iowa16",
      timeout: 86_400,
      auto_pause: true,
      secure: false,
      metadata: { fluffybot: "1", boat_id: "bx_23456789", boat_name: "test" },
    });
    expect(create.idempotencyKey).toBe("fluffybot-launch-bx_23456789");
    expect(taskId).toBe("sb-1");
  });

  it("repeats a launch after a 5xx and the same key replays the first sandbox", async () => {
    const { fake, client } = setup();
    fake.failNext("POST /sandboxes", 502);
    const metadata = { fluffybot: "1", boat_id: "bx_abcdefgh" };
    const first = await client.launch(fake.templateName, { idcName: "us-central-iowa16", metadata });
    expect(first.taskId).toBe("sb-1");
    expect(fake.callsTo("POST", /^\/sandboxes$/)).toHaveLength(2);
    // A cross-restart retry (fresh client, same key) returns the same sandbox instead of billing twice.
    const restarted = new AgentboxV2Client({ apiKey: fake.apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {} });
    const replayed = await restarted.launch(fake.templateName, { idcName: "us-central-iowa16", metadata });
    expect(replayed.taskId).toBe("sb-1");
    expect(fake.sandboxes.size).toBe(1);
  });

  it("maps gateway and control-plane error shapes without echoing the key", async () => {
    const { fake } = setup();
    const wrong = new AgentboxV2Client({ apiKey: "secret-key-value", baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {} });
    const error = await wrong.getAgent(fake.templateName).catch((caught) => caught);
    expect(error).toBeInstanceOf(AgentboxError);
    expect(error).toMatchObject({ status: 401, message: "Invalid API key." });
    expect(JSON.stringify(error)).not.toContain("secret-key-value");
  });

  it("unwraps the sandbox detail envelope and lists with metadata filters", async () => {
    const { fake, client } = setup();
    const taskId = await launched(fake, client, { fluffybot: "1", boat_id: "bx_listtest" });
    const detail = await client.getSandbox(taskId);
    expect(detail).toMatchObject({ id: taskId, status: "running", task_status: "running", sandbox_key: "i00000000000000000001", domain: FAKE_V2_DOMAIN });
    const page = await client.listSandboxes({ metadata: { fluffybot: "1", boat_id: "bx_listtest" }, page: 1, pageSize: 5 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ id: taskId, status: "running" });
    expect(fake.callsTo("GET", /^\/sandboxes$/).at(-1)?.query).toMatchObject({ "metadata[fluffybot]": "1", "metadata[boat_id]": "bx_listtest", page: "1", page_size: "5" });
    const empty = await client.listSandboxes({ metadata: { boat_id: "bx_nope" } });
    expect(empty.items).toEqual([]);
  });

  it("runs commands on the data plane with the sandbox token, and polls past the sync wait", async () => {
    const { fake, client } = setup();
    fake.exec = (command) => (command.includes("slow") ? { polls: 1, stdout: "later" } : { exit_code: 0, stdout: `ran ${command}` });
    const taskId = await launched(fake, client);
    const quick = await client.execute(taskId, "echo hi", { waitTimeoutSeconds: 99 });
    expect(quick).toMatchObject({ accepted: false, execution: { status: "succeeded", exit_code: 0, stdout: "ran echo hi" } });
    // The create response already carried the connection, so no connect call was needed.
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)).toHaveLength(0);
    const execCall = fake.callsTo("POST", /^\/executions$/)[0];
    const sandbox = fake.sandboxes.get(taskId);
    expect(execCall.plane).toBe(taskId);
    expect(execCall.accessToken).toBe(sandbox?.token);
    expect(execCall.authorization).toBeNull();
    expect(execCall.query).toMatchObject({ wait: "true", wait_timeout_seconds: "25" });
    expect(execCall.body).toEqual({ action: "exec", parameters: { command: "echo hi" } });
    expect(execCall.idempotencyKey).toMatch(/^fluffybot-exec-/);

    const slow = await client.execute(taskId, "slow", { waitTimeoutSeconds: 1 });
    expect(slow.accepted).toBe(true);
    const id = slow.execution.execution_id as string;
    expect((await client.getExecution(taskId, id)).status).toBe("running");
    expect(await client.getExecution(taskId, id)).toMatchObject({ status: "succeeded", stdout: "later" });
  });

  it("connects on the first data-plane call of a fresh client (adapter restart)", async () => {
    const { fake, client } = setup();
    const taskId = await launched(fake, client);
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)).toHaveLength(0);
    const restarted = new AgentboxV2Client({ apiKey: fake.apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {} });
    await restarted.execute(taskId, "after restart");
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)).toHaveLength(1);
    await restarted.execute(taskId, "again");
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)).toHaveLength(1);
  });

  it("reconnects after a resume and when the data plane refuses the cached token", async () => {
    const { fake, client } = setup();
    const taskId = await launched(fake, client);
    await client.execute(taskId, "one");
    await client.pause(taskId);
    await client.getSandbox(taskId);
    await client.getSandbox(taskId); // settles pausing -> paused
    const resumed = await client.resume(taskId);
    expect(resumed.state).toBe("resuming");
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/resume$/)[0].body).toEqual({ timeout: 86_400 });
    await client.getSandbox(taskId);
    await client.getSandbox(taskId); // settles resuming -> running
    await client.execute(taskId, "two");
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)).toHaveLength(1);

    fake.rotateToken(taskId);
    await client.execute(taskId, "three");
    expect(fake.callsTo("POST", /^\/sandboxes\/sb-1\/connect$/)).toHaveLength(2);
    expect(fake.callsTo("POST", /^\/executions$/).at(-1)?.accessToken).toBe(`${fake.sandboxes.get(taskId)?.token}`);
  });

  it("uploads and downloads files on the data plane and validates paths before sending", async () => {
    const { fake, client } = setup();
    const taskId = await launched(fake, client);
    await client.uploadFile(taskId, "/root/note.txt", Buffer.from("hello\n"));
    expect(fake.files.get(`${taskId}:/root/note.txt`)?.toString()).toBe("hello\n");
    const upload = fake.callsTo("POST", /^\/files$/)[0];
    expect(upload.query).toMatchObject({ path: "/root/note.txt" });
    expect(upload.plane).toBe(taskId);
    const bytes = await client.downloadFile(taskId, "/root/note.txt");
    expect(bytes.toString()).toBe("hello\n");
    await expect(client.downloadFile(taskId, "etc/passwd")).rejects.toMatchObject({ status: 400 });
    await expect(client.uploadFile(taskId, "/a/../b", Buffer.from("x"))).rejects.toMatchObject({ status: 400 });
  });

  it("reports an unreachable service as status 0 and retriably repeats reads", async () => {
    const { fake, client, slept } = setup();
    fake.failNext("GET /sandboxes", 503, 429);
    const page = await client.listSandboxes();
    expect(page.items).toEqual([]);
    expect(fake.callsTo("GET", /^\/sandboxes$/)).toHaveLength(3);
    expect(slept).toEqual([250, 750]);

    const dead = new AgentboxV2Client({
      apiKey: "secret-key-value",
      baseUrl: FAKE_V2_BASE,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
      sleep: async () => {},
    });
    const error = await dead.getAgent("x").catch((caught) => caught);
    expect(error).toMatchObject({ status: 0, code: "transport" });
    expect(String(error.message)).not.toContain("secret-key-value");
  });

  it("creates, reads, lists and deletes snapshots", async () => {
    const { fake, client } = setup();
    const taskId = await launched(fake, client);
    fake.snapshotSettleAfter = 1;
    const created = await client.createSnapshot(taskId, { fluffybot: "1", boat_id: "bx_23456789" }, "fluffybot-snapshot-k1");
    expect(created).toMatchObject({ status: "creating", idc: "us-central-iowa16", metadata: { fluffybot: "1", boat_id: "bx_23456789" } });
    const [post] = fake.callsTo("POST", /^\/snapshots$/);
    expect(post.body).toEqual({ sandbox_id: taskId, metadata: { fluffybot: "1", boat_id: "bx_23456789" } });
    expect(post.idempotencyKey).toBe("fluffybot-snapshot-k1");
    expect((await client.getSnapshot(created.id)).status).toBe("ready");
    const listed = await client.listSnapshots({ page: 1, pageSize: 50 });
    expect(listed).toMatchObject({ total: 1, page: 1, page_size: 50 });
    expect(listed.items[0]).toMatchObject({ id: created.id, status: "ready", createdAt: expect.stringMatching(/^2026-/) });
    expect(fake.callsTo("GET", /^\/snapshots$/)[0].query).toMatchObject({ page: "1", page_size: "50" });
    await client.deleteSnapshot(created.id);
    expect(fake.snapshots.size).toBe(0);
    await expect(client.getSnapshot(created.id)).rejects.toMatchObject({ status: 404 });
  });

  it("launches from a snapshot with a caller's idempotency key", async () => {
    const { fake, client } = setup();
    const source = await launched(fake, client);
    const snapshot = await client.createSnapshot(source, {}, "k");
    await client.launch(fake.templateName, { snapshotId: snapshot.id, idcName: "us-central-iowa16", idempotencyKey: "fluffybot-restore-x", metadata: { fluffybot: "1", boat_id: "bx_23456789" } });
    const restore = fake.callsTo("POST", /^\/sandboxes$/).at(-1)!;
    expect(restore.body).toMatchObject({ snapshot_id: snapshot.id, idc_name: "us-central-iowa16" });
    expect(restore.idempotencyKey).toBe("fluffybot-restore-x");
    await expect(client.deleteSnapshot(snapshot.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe("the bots' computer Template", () => {
  const spec = { name: "fluffybot-desktop", image: "docker.io/example/fluffybot-sandbox:1", idc: "us-central-iowa16", product: "gmi.sandbox.medium" };

  it("is left alone when the account already has it", async () => {
    const { fake, client } = setup();
    await expect(client.ensureTemplate(spec)).resolves.toBe("exists");
    expect(fake.callsTo("POST", /^\/templates$/)).toHaveLength(0);
  });

  it("is registered once in an account that has none, and a retry makes no second one", async () => {
    const { fake, client } = setup();
    const fresh = { ...spec, name: "fluffybot-desktop-new" };
    await expect(client.ensureTemplate(fresh)).resolves.toBe("registered");
    const [call] = fake.callsTo("POST", /^\/templates$/);
    expect(call!.body).toEqual(templateBody(fresh));
    expect(call!.idempotencyKey).toMatch(/^fluffybot-template-[0-9a-f]{32}$/);
    await expect(client.ensureTemplate(fresh)).resolves.toBe("exists");
    await expect(client.getAgent(fresh.name)).rejects.toMatchObject({ status: 409 });
  });

  it("is the one sandbox/gmi-template.json describes", () => {
    const documented = JSON.parse(readFileSync(new URL("../../sandbox/gmi-template.json", import.meta.url), "utf8"));
    expect(templateBody({ ...spec, image: documented.build.source.image })).toEqual(documented);
  });
});
