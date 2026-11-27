import { describe, expect, it } from "vitest";

import { AgentboxClient, AgentboxError } from "./client.ts";
import { createFakeAgentbox, FAKE_AGENTBOX_BASE } from "./fake-agentbox.ts";

function setup() {
  const fake = createFakeAgentbox();
  const slept: number[] = [];
  const client = new AgentboxClient({
    apiKey: fake.apiKey,
    baseUrl: FAKE_AGENTBOX_BASE,
    fetch: fake.fetch,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  return { fake, client, slept };
}

describe("Agentbox REST client", () => {
  it("sends the bearer key and a user agent, and parses the gateway's error shape", async () => {
    const { fake, client } = setup();
    await client.getAgent(fake.slug);
    expect(fake.calls[0]).toMatchObject({ method: "GET", path: "/deployments/fluffybot-desktop", authorization: `Bearer ${fake.apiKey}` });
    const error = await client.getSandbox("task-404").catch((caught) => caught);
    expect(error).toBeInstanceOf(AgentboxError);
    expect(error).toMatchObject({ status: 404, code: "not_found", message: "task not found" });
  });

  it("retries reads on 5xx and 429 with backoff", async () => {
    const { fake, client, slept } = setup();
    fake.failNext("GET /tasks", 503, 429);
    const page = await client.listSandboxes({ metadata: { fluffybot: "1" } });
    expect(page.items).toEqual([]);
    expect(fake.callsTo("GET", /^\/tasks$/)).toHaveLength(3);
    expect(slept).toEqual([250, 750]);
    expect(fake.calls.at(-1)?.query).toMatchObject({ "metadata[fluffybot]": "1", page: "1", page_size: "20" });
  });

  it("never repeats a launch after a 5xx, but does after a 429", async () => {
    const { fake, client } = setup();
    fake.failNext("POST /deployments/fluffybot-desktop/tasks", 502);
    await expect(client.launch(fake.slug, { idcName: "x", instanceType: "y" })).rejects.toMatchObject({ status: 502 });
    expect(fake.callsTo("POST", /\/tasks$/)).toHaveLength(1);

    fake.failNext("POST /deployments/fluffybot-desktop/tasks", 429);
    const launched = await client.launch(fake.slug, { idcName: "x", instanceType: "y", metadata: { fluffybot: "1" } });
    expect(launched.taskId).toMatch(/^task-/);
    expect(fake.callsTo("POST", /\/tasks$/)).toHaveLength(3);
  });

  it("reports an unreachable service as status 0 without echoing the key", async () => {
    const client = new AgentboxClient({
      apiKey: "secret-key-value",
      baseUrl: FAKE_AGENTBOX_BASE,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
      sleep: async () => {},
    });
    const error = await client.getAgent("a").catch((caught) => caught);
    expect(error).toMatchObject({ status: 0, code: "transport" });
    expect(String(error.message)).not.toContain("secret-key-value");
    await expect(client.launch("a", { idcName: "x", instanceType: "y" })).rejects.toMatchObject({ status: 0 });
  });

  it("marks an execution still running after the synchronous wait as accepted", async () => {
    const { fake, client } = setup();
    fake.exec = () => ({ polls: 1, stdout: "later" });
    const { taskId } = await client.launch(fake.slug, { idcName: "x", instanceType: "y" });
    await client.getSandbox(taskId);
    const first = await client.execute(taskId, "sleep 30", { waitTimeoutSeconds: 99 });
    expect(first.accepted).toBe(true);
    expect(fake.callsTo("POST", /\/executions$/)[0].body).toMatchObject({ wait: true, wait_timeout_seconds: 25 });
    const id = first.execution.execution_id as string;
    expect((await client.getExecution(taskId, id)).status).toBe("running");
    expect(await client.getExecution(taskId, id)).toMatchObject({ status: "succeeded", exit_code: 0, stdout: "later" });
  });

  it("refuses relative or dot-segment file paths before sending", async () => {
    const { fake, client } = setup();
    await expect(client.downloadFile("task-1", "etc/passwd")).rejects.toMatchObject({ status: 400 });
    await expect(client.uploadFile("task-1", "/a/../b", Buffer.from("x"))).rejects.toMatchObject({ status: 400 });
    expect(fake.calls).toHaveLength(0);
  });
});
