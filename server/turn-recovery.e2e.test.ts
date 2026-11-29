import { createServer, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { launchVerificationServer, runControl } from "../scripts/control-fluffybot.ts";

type ChatRequest = { model: string; messages: Array<{ role: string; content?: unknown }> };

async function provider(handle: (request: ChatRequest, key: string) => { status: number; body?: unknown; text?: string }, models: string[]) {
  const requests: ChatRequest[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      return;
    }
    if (req.method !== "POST") { res.writeHead(404); res.end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body) as ChatRequest;
    requests.push(request);
    const answer = handle(request, String(req.headers.authorization ?? ""));
    if (answer.status !== 200) {
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: answer.text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture provider address missing");
  return { server, requests, url: `http://127.0.0.1:${address.port}/v1` };
}

async function closeAll(servers: Server[]) {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it("a bot turn recovers by itself through the real harness: a retired model, a refused key with and without fallback", async () => {
  let keyRefused = false;
  let retired = false;
  const listed = ["acme/current", "acme/retired"];
  const primary = await provider((request) => {
    if (keyRefused) return { status: 401, body: { error: { message: "Incorrect API key provided.", code: "invalid_api_key" } } };
    if (retired && request.model === "acme/retired") return { status: 404, body: { error: { message: "The model `acme/retired` does not exist.", code: "model_not_found" } } };
    return { status: 200, text: `Answered by ${request.model}.` };
  }, listed);
  const backup = await provider(() => ({ status: 200, text: "Answered by the backup." }), ["fixture-backup"]);
  const fixture = await launchVerificationServer().catch(async (error) => {
    await closeAll([primary.server, backup.server]);
    throw error;
  });
  const evidence: unknown[] = [{ fixture: fixture.info }];
  const control = async (args: string[]) => {
    const result = await runControl([...args, "--url", fixture.info.url]) as any;
    evidence.push({ command: args, result });
    return result;
  };
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json() as any;
    expect(response.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
    return result;
  };
  const raw = async (threadId: string) => (await api("GET", `/api/threads/${encodeURIComponent(threadId)}/messages?limit=30`)).messages as any[];
  try {
    await api("PATCH", "/api/config", { openaiCompat: { key: "synthetic-primary-key", url: primary.url, model: "acme/current" } });
    await api("PATCH", "/api/config", { groq: { key: "synthetic-backup-key", url: backup.url } });
    await api("POST", "/api/instances/openaiCompat/refresh-models", {});
    await api("POST", "/api/instances/groq/refresh-models", {});
    for (const starter of (await api("GET", "/api/bots")).bots) await api("PATCH", `/api/bots/${starter.id}`, { chiefOfStaff: false });

    const { bot } = await control(["new-bot", "--name", "Self recovering"]);
    const threadId = bot.activeTaskId;
    await control(["set-model", "--bot", bot.id, "--instance", "openaiCompat", "--model", "acme/retired"]);
    expect(bot.fallbackOnFailure).toBeUndefined();
    retired = true;
    listed.splice(listed.indexOf("acme/retired"), 1);
    await control(["send", "--bot", bot.id, "--task", threadId, "--text", "Hello after retirement."]);
    expect((await control(["wait", "--bot", bot.id, "--task", threadId, "--timeout", "20"])).status).toBe("settled");
    expect(primary.requests.map((request) => request.model)).toEqual(["acme/retired", "acme/current"]);
    const notice = (await raw(threadId)).find((message) => message.tool?.recovery?.kind === "model");
    expect(notice?.tool).toMatchObject({ ok: true, recovery: { keep: { instanceId: "openaiCompat", model: "acme/current" } } });
    expect(notice.tool.name).not.toContain("synthetic");
    // The conversation keeps the model that worked: its next turn goes straight there, before anyone presses Keep.
    await control(["send", "--bot", bot.id, "--task", threadId, "--text", "And once more."]);
    expect((await control(["wait", "--bot", bot.id, "--task", threadId, "--timeout", "20"])).status).toBe("settled");
    expect(primary.requests.map((request) => request.model)).toEqual(["acme/retired", "acme/current", "acme/current"]);
    const saved = (await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === bot.id);
    expect(saved.modelSelection.model).toBe("acme/retired");
    await api("PATCH", `/api/bots/${bot.id}/tasks/${threadId}`, { modelSelection: notice.tool.recovery.keep, updateBotDefault: true, requireAvailableModel: true });
    expect((await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === bot.id).modelSelection.model).toBe("acme/current");

    keyRefused = true;
    await api("PATCH", `/api/bots/${bot.id}`, { fallback: [{ instanceId: "groq", model: "fixture-backup" }] });
    await control(["send", "--bot", bot.id, "--task", threadId, "--text", "Carry on elsewhere."]);
    await expect.poll(async () => (await raw(threadId)).some((message) => message.role === "bot" && message.text === "Answered by the backup."), { timeout: 20_000 }).toBe(true);
    expect(backup.requests).toHaveLength(1);
    const userLines = (await raw(threadId)).filter((message) => message.role === "user" && message.text === "Carry on elsewhere.");
    expect(userLines.length).toBeGreaterThanOrEqual(1);

    const { bot: strict } = await control(["new-bot", "--name", "Stays put"]);
    await control(["set-model", "--bot", strict.id, "--instance", "openaiCompat", "--model", "acme/current"]);
    await api("PATCH", `/api/bots/${strict.id}`, { fallback: [{ instanceId: "groq", model: "fixture-backup" }], fallbackOnFailure: false });
    expect((await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === strict.id).fallbackOnFailure).toBe(false);
    await control(["send", "--bot", strict.id, "--task", strict.activeTaskId, "--text", "Do not move me."]);
    expect((await control(["wait", "--bot", strict.id, "--task", strict.activeTaskId, "--timeout", "20"])).status).toBe("failed");
    expect(backup.requests).toHaveLength(1);
    const failed = (await raw(strict.activeTaskId)).find((message) => message.tool?.ok === false);
    expect(failed.tool.name).toMatch(/Settings → API keys/);
    evidence.push({ primaryRequests: primary.requests.length, backupRequests: backup.requests.length });
  } finally {
    const evidencePath = `${fixture.info.logPath}.turn-recovery.json`;
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.info(JSON.stringify({ evidencePath }));
    await fixture.close();
    await closeAll([primary.server, backup.server]);
  }
}, 150_000);
