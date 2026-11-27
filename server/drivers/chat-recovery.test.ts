// A loopback provider refuses requests the way real ones do; MCP runs over real stdio and writes only in a temporary folder.
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { RuntimeEvent, SendTurnInput } from "../contracts.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents } from "../testing/events.ts";
import { closestModel, createRequestQuirks, refusedTools, retiredModel, safeChatRequest } from "./chat-recovery.ts";
import type { ChatToolDefinition } from "./chat-mcp-tools.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

type Json = Record<string, unknown>;
interface ChatRequest { model: string; messages: Json[]; tools?: Array<{ function: { name: string } }>; stream_options?: unknown }

const tool = (name: string): ChatToolDefinition => ({ type: "function", function: { name, description: name, parameters: { type: "object", properties: { a: { type: "string" } } } } });

describe("recovery rules", () => {
  it("reads a model its provider no longer serves, and nothing else", () => {
    expect(retiredModel(404, '{"error":{"message":"The model `gpt-4-0314` does not exist or you do not have access to it.","code":"model_not_found"}}')).toBe(true);
    expect(retiredModel(400, '{"error":{"message":"The model `llama3-70b-8192` has been decommissioned and is no longer supported."}}')).toBe(true);
    expect(retiredModel(404, '[{"error":{"code":404,"message":"models/gemini-2.0-flash is not found for API version v1beta"}}]')).toBe(true);
    expect(retiredModel(404, "Not Found")).toBe(false);
    expect(retiredModel(400, '{"error":{"message":"Unrecognized request argument supplied: stream_options"}}')).toBe(false);
    expect(retiredModel(500, '{"error":{"message":"model not found"}}')).toBe(false);
  });

  it("picks the nearest live model, else the provider's default", () => {
    const catalog = { default: "openai/gpt-6-astra", options: ["openai/gpt-6-astra", "google/gemini-4-neon", "google/gemini-3.8-flash", "meta/llama-5"].map((id) => ({ id, label: id })) };
    expect(closestModel("google/gemini-2.0-flash", catalog)).toBe("google/gemini-3.8-flash");
    expect(closestModel("google/gemini-2.5-pro", catalog)).toBe("google/gemini-4-neon");
    expect(closestModel("mistral/old", catalog)).toBe("openai/gpt-6-astra");
    expect(closestModel("only", { default: "only", options: [{ id: "only", label: "only" }] })).toBeUndefined();
  });

  it("leaves out the tool a schema refusal names, by name or by place", () => {
    const tools = [tool("ask_user"), tool("fixture_a"), tool("fixture_b")];
    expect(refusedTools("Invalid schema for function 'fixture_b': array schema missing items.", tools)?.dropped).toEqual(["fixture_b"]);
    expect(refusedTools("GenerateContentRequest.tools[0].function_declarations[1].parameters.properties: should be non-empty", tools)?.dropped).toEqual(["fixture_a"]);
    expect(refusedTools("Invalid 'tools': array too long. Expected an array with maximum length 2", tools, (name) => name === "ask_user"))
      .toEqual({ left: [tools[0], tools[1]], dropped: ["fixture_b"], limit: 2 });
    expect(refusedTools("Invalid request", tools)).toBeNull();
  });

  it("sends only what every endpoint accepts in a safe request", () => {
    const safe = safeChatRequest({
      model: "m", stream: true, stream_options: { include_usage: true }, reasoning_effort: "high", temperature: 0.2, provider: { order: ["x"] },
      tools: [{ type: "function", function: { name: "t", description: "", parameters: { $schema: "x", type: "object", additionalProperties: false, properties: { a: { type: "string" } } } } }],
      messages: [{ role: "assistant", content: null, reasoning_content: "r", tool_calls: [{ id: "c", type: "function", function: { name: "t", arguments: "{}" }, extra_content: { google: { thought_signature: "s" } } }] }],
    }, false);
    expect(safe).toEqual({
      model: "m", stream: true,
      tools: [{ type: "function", function: { name: "t", description: "", parameters: { type: "object", properties: { a: { type: "string" } } } } }],
      messages: [{ role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "t", arguments: "{}" } }] }],
    });
  });

  it("remembers a provider and model that needed the safe request, until it expires", () => {
    const directory = mkdtempSync(join(tmpdir(), "fluffybot-quirks-"));
    try {
      let now = 1_000;
      const file = join(directory, "quirks.json");
      createRequestQuirks(file, () => now).remember("https://api.example.test/v1", "m");
      expect(readFileSync(file, "utf8")).not.toContain("example");
      const later = createRequestQuirks(file, () => now);
      expect(later.has("https://api.example.test/v1/", "m")).toBe(true);
      expect(later.has("https://api.example.test/v1", "other")).toBe(false);
      now += 15 * 24 * 60 * 60_000;
      expect(createRequestQuirks(file, () => now).has("https://api.example.test/v1", "m")).toBe(false);
    } finally {
      void removeTempDir(directory);
    }
  });
});

const MCP_SCRIPT = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [effects] = process.argv.slice(2);
const schema = { type: "object", properties: { value: { type: "string" } }, required: ["value"] };
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") reply(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
  else if (request.method === "tools/list") reply(request.id, { tools: ["write", "bad", "extra"].map((name) => ({ name, description: "Synthetic " + name, inputSchema: schema })) });
  else if (request.method === "tools/call") {
    appendFileSync(effects, JSON.stringify(request.params) + "\\n");
    reply(request.id, { content: [{ type: "text", text: "wrote " + request.params.arguments.value }] });
  } else if (request.id !== undefined && request.method === "ping") reply(request.id, {});
});
`;

type Script = (body: ChatRequest, response: ServerResponse, round: number) => void;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function refuse(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { message } }));
}

function stream(response: ServerResponse, delta: Json, finish: string) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  response.end("data: [DONE]\n\n");
}

const answer = (response: ServerResponse, text = "Done.") => stream(response, { content: text }, "stop");
const call = (response: ServerResponse, id = "call-1") =>
  stream(response, { tool_calls: [{ index: 0, id, type: "function", function: { name: "fixture_write", arguments: '{"value":"once"}' } }] }, "tool_calls");

async function fixture(script: Script, models: string[] = []) {
  const directory = mkdtempSync(join(tmpdir(), "fluffybot-chat-recovery-"));
  const requests: ChatRequest[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      return;
    }
    let data = "";
    for await (const part of request) data += part.toString();
    const body = JSON.parse(data) as ChatRequest;
    requests.push(body);
    script(body, response, requests.length);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind TCP");
  const helper = join(directory, "mcp.mjs");
  const effects = join(directory, "effects.ndjson");
  writeFileSync(helper, MCP_SCRIPT);
  const instance = await OpenAICompatDriver.create({
    instanceId: "provider", displayName: "Fixture AI", enabled: true,
    config: { url: `http://127.0.0.1:${address.port}/v1`, apiKeyEnv: "FIXTURE_RECOVERY_KEY" },
    environment: { FIXTURE_RECOVERY_KEY: "fixture-key" },
  });
  const recorder = recordEvents(instance.adapter);
  cleanups.push(async () => {
    recorder.stop();
    await instance.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await removeTempDir(directory);
  });
  const integrations: SendTurnInput["integrations"] = { custom: { fixture: { command: process.execPath, args: [helper, effects], env: {} } } };
  const run = async (input: Partial<SendTurnInput> = {}) => {
    const threadId = randomUUID();
    const { turnId } = await instance.adapter.sendTurn({ threadId, text: "Write once.", model: "acme/chat-1", integrations, approvalMode: "full", ...input });
    return await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId, 20_000) as Extract<RuntimeEvent, { type: "turn.completed" }>;
  };
  const notices = () => recorder.events.filter((event): event is Extract<RuntimeEvent, { type: "runtime.notice" }> => event.type === "runtime.notice" && Boolean(event.recovery));
  const ran = () => existsSync(effects) ? readFileSync(effects, "utf8").trim().split("\n").length : 0;
  return { requests, run, notices, ran, recorder };
}

describe("a turn that recovers by itself", () => {
  it("moves a model its provider no longer serves to the nearest live one, for this turn, and offers to keep it", async () => {
    const f = await fixture((body, response) => body.model === "acme/chat-1"
      ? refuse(response, 404, "The model `acme/chat-1` does not exist or you do not have access to it.")
      : answer(response), ["acme/chat-3", "other/thing"]);
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.requests.map((request) => request.model)).toEqual(["acme/chat-1", "acme/chat-3"]);
    expect(f.notices()).toEqual([expect.objectContaining({
      message: expect.stringContaining("no longer serves acme/chat-1, so this turn used acme/chat-3"),
      recovery: { kind: "model", keep: { instanceId: "provider", model: "acme/chat-3" } },
    })]);
  });

  it("switches a retired model only once in a turn", async () => {
    const f = await fixture((body, response) => refuse(response, 404, `The model \`${body.model}\` has been deprecated.`), ["acme/chat-3"]);
    expect(await f.run()).toMatchObject({ ok: false });
    expect(f.requests).toHaveLength(2);
  });

  it("sends a refused request once more without optional settings, and later turns on that model start that way", async () => {
    const f = await fixture((body, response) => body.stream_options
      ? refuse(response, 400, "Unrecognized request argument supplied: stream_options")
      : answer(response));
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.requests.map((request) => "stream_options" in request)).toEqual([true, false]);
    expect(f.notices().map((notice) => notice.recovery?.kind)).toEqual(["safe-request"]);
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.requests).toHaveLength(3);
    expect(f.requests[2]).not.toHaveProperty("stream_options");
    expect(f.notices()).toHaveLength(1);
  });

  it("tries the safe request only once", async () => {
    const f = await fixture((_body, response) => refuse(response, 400, "Invalid request: something else"));
    expect(await f.run({ model: "acme/stubborn" })).toMatchObject({ ok: false });
    expect(f.requests).toHaveLength(2);
  });

  it("leaves out a tool whose schema the provider refused, and names it", async () => {
    const f = await fixture((body, response) => body.tools?.some((entry) => entry.function.name === "fixture_bad")
      ? refuse(response, 400, "Invalid schema for function 'fixture_bad': In context=(), array schema missing items.")
      : answer(response));
    expect(await f.run({ model: "acme/tools" })).toMatchObject({ ok: true });
    expect(f.requests[1]!.tools?.map((entry) => entry.function.name)).not.toContain("fixture_bad");
    expect(f.requests[1]!.tools?.map((entry) => entry.function.name)).toContain("fixture_write");
    expect(f.notices()).toEqual([expect.objectContaining({ message: expect.stringContaining('"fixture_bad"'), recovery: { kind: "tools" } })]);
  });

  it("trims the tools to the count the provider takes", async () => {
    const f = await fixture((body, response) => (body.tools?.length ?? 0) > 2
      ? refuse(response, 400, "Invalid 'tools': array too long. Expected an array with maximum length 2, but got an array with length 4 instead.")
      : answer(response));
    expect(await f.run({ model: "acme/few-tools" })).toMatchObject({ ok: true });
    expect(f.requests[1]!.tools).toHaveLength(2);
    expect(f.notices()[0]).toMatchObject({ message: expect.stringContaining("takes at most 2 tools"), recovery: { kind: "tools" } });
  });

  it("leaves out older messages once when the conversation is past the model's context window", async () => {
    const transcript = Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? "assistant" as const : "user" as const, text: `earlier ${index} ${"x".repeat(2_000)}` }));
    const f = await fixture((_body, response, round) => round === 1
      ? refuse(response, 400, "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.")
      : answer(response));
    expect(await f.run({ model: "acme/short", transcript })).toMatchObject({ ok: true });
    expect(f.requests[1]!.messages.length).toBeLessThan(f.requests[0]!.messages.length);
    expect(f.notices().map((notice) => notice.recovery?.kind)).toEqual(["context"]);
  });

  it("never runs a tool call again: after a tool ran, only the refused request goes again", async () => {
    const f = await fixture((body, response, round) => {
      if (round === 1) return call(response);
      if (body.stream_options) return refuse(response, 400, "Unrecognized request argument supplied: stream_options");
      answer(response, "Wrote it.");
    });
    expect(await f.run({ model: "acme/after-tool" })).toMatchObject({ ok: true });
    expect(f.ran()).toBe(1);
    expect(f.requests).toHaveLength(3);
    expect(f.requests[2]!.messages.filter((message) => message.role === "tool")).toHaveLength(1);
  });

  it("does not retry a refused key, and ends the turn as a sign-in problem", async () => {
    const f = await fixture((_body, response) => refuse(response, 401, "Incorrect API key provided."));
    const ended = await f.run({ model: "acme/keyed" });
    expect(ended).toMatchObject({ ok: false, stopReason: "auth_required" });
    expect(f.requests).toHaveLength(1);
    expect(f.recorder.events).toContainEqual(expect.objectContaining({ type: "runtime.error", message: expect.stringContaining("Settings → API keys") }));
    expect(f.notices()).toEqual([]);
  });
});
