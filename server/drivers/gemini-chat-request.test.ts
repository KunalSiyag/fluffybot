// A loopback stand-in for Gemini's OpenAI-compatible endpoint refuses what Gemini refuses; MCP runs over real stdio.
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { SendTurnInput } from "../contracts.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents } from "../testing/events.ts";
import { geminiChatRequest, geminiParameters, isGeminiTarget } from "./gemini-chat-request.ts";
import { httpErrorDetail, rejectsReasoningReplay } from "./openai-chat-refusals.ts";
import { ChatToolCalls } from "./openai-chat-protocol.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

type Json = Record<string, unknown>;

/** The fields of Gemini's Schema object (https://ai.google.dev/api/generate-content#Resource:Schema) this request may use. */
const SCHEMA_FIELDS = new Set(["type", "format", "description", "enum", "items", "properties", "required", "minimum", "maximum", "minLength", "maxLength", "anyOf", "default"]);

function schemaProblems(node: unknown, path: string, root = false): string[] {
  if (!node || typeof node !== "object" || Array.isArray(node)) return [`${path}: not an object`];
  const schema = node as Json;
  const problems: string[] = [];
  for (const key of Object.keys(schema)) if (!SCHEMA_FIELDS.has(key)) problems.push(`Unknown name "${key}" at '${path}'`);
  if (Array.isArray(schema.anyOf)) {
    if (Object.keys(schema).length > 1) problems.push(`${path}: when using any_of, it must be the only field set`);
    schema.anyOf.forEach((branch, index) => problems.push(...schemaProblems(branch, `${path}.anyOf[${index}]`)));
    return problems;
  }
  if (typeof schema.type !== "string") problems.push(`${path}.type: must be one type`);
  if (schema.enum !== undefined && (schema.type !== "string" || !Array.isArray(schema.enum) || schema.enum.some((value) => typeof value !== "string"))) {
    problems.push(`${path}.enum: only for STRING`);
  }
  if (schema.type === "array") {
    if (!schema.items) problems.push(`${path}.items: missing field`);
    else problems.push(...schemaProblems(schema.items, `${path}.items`));
  }
  const properties = schema.properties as Json | undefined;
  if (root && (!properties || !Object.keys(properties).length)) problems.push(`${path}.properties: should be non-empty for OBJECT type`);
  for (const [name, child] of Object.entries(properties ?? {})) problems.push(...schemaProblems(child, `${path}.properties[${name}]`));
  if (Array.isArray(schema.required)) {
    for (const name of schema.required) if (!properties || !Object.hasOwn(properties, name as string)) problems.push(`${path}.required: ${String(name)} is not a property`);
  }
  return problems;
}

const MESSY_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  $defs: { Unit: { type: "string", enum: ["c", "f"], description: "Temperature unit." } },
  properties: {
    city: { type: "string", format: "uri", minLength: 1, examples: ["https://example.com"], pattern: "^.+$", title: "City" },
    unit: { $ref: "#/$defs/Unit" },
    days: { type: "integer", exclusiveMinimum: 0, maximum: 14 },
    note: { type: ["string", "null"], description: "Optional note." },
    mode: { const: "fast" },
    level: { type: "integer", enum: [1, 2, 3] },
    tags: { type: "array", maxItems: 5, uniqueItems: true },
    when: { oneOf: [{ type: "string", format: "date-time" }, { type: "number" }] },
    meta: { type: "object", additionalProperties: { type: "string" }, propertyNames: { pattern: "^[a-z]+$" } },
    nested: { allOf: [{ type: "object", properties: { a: { type: "string" } }, required: ["a"] }, { properties: { b: { type: "number" } } }] },
  },
  required: ["city"],
};

describe("Gemini tool parameters", () => {
  it("keeps only the schema fields Gemini accepts", () => {
    const fitted = geminiParameters(MESSY_SCHEMA);
    expect(schemaProblems(fitted, "parameters", true)).toEqual([]);
    expect(fitted).toMatchObject({
      type: "object",
      required: ["city"],
      properties: {
        city: { type: "string", minLength: 1 },
        unit: { type: "string", enum: ["c", "f"], description: "Temperature unit." },
        days: { type: "integer", maximum: 14 },
        note: { type: "string", description: "Optional note." },
        mode: { type: "string", enum: ["fast"] },
        level: { type: "integer", description: "One of: 1, 2, 3." },
        tags: { type: "array", items: { type: "string" } },
        when: { anyOf: [{ type: "string", format: "date-time" }, { type: "number" }] },
        meta: { type: "object" },
        nested: { type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a"] },
      },
    });
  });

  it("omits the parameters of a tool that takes none", () => {
    expect(geminiParameters({ type: "object", properties: {} })).toBeUndefined();
    expect(geminiParameters({ type: "object", additionalProperties: false })).toBeUndefined();
    expect(geminiParameters({})).toBeUndefined();
  });

  it("drops required names that are not properties", () => {
    expect(geminiParameters({ type: "object", properties: { a: { type: "string" } }, required: ["a", "gone"] })).toEqual({
      type: "object", properties: { a: { type: "string" } }, required: ["a"],
    });
  });

  it("ends a recursive $ref instead of following it forever", () => {
    const tree = { type: "object", properties: { name: { type: "string" }, children: { type: "array", items: { $ref: "#" } } } };
    const fitted = geminiParameters(tree);
    expect(schemaProblems(fitted, "parameters", true)).toEqual([]);
    const nested = geminiParameters({ $defs: { Node: { anyOf: [{ $ref: "#/$defs/Node" }, { type: "null" }] } }, type: "object", properties: { node: { $ref: "#/$defs/Node" } } });
    expect(schemaProblems(nested, "parameters", true)).toEqual([]);
    const folded = geminiParameters({ type: "object", allOf: [{ $ref: "#" }], properties: { a: { type: "string" } } });
    expect(schemaProblems(folded, "parameters", true)).toEqual([]);
  });

  it("offers each root alternative's fields as optional fields", () => {
    const fitted = geminiParameters({
      type: "object",
      anyOf: [{ properties: { url: { type: "string" } }, required: ["url"] }, { properties: { path: { type: "string" } }, required: ["path"] }],
    });
    expect(fitted).toEqual({ type: "object", properties: { url: { type: "string" }, path: { type: "string" } } });
  });
});

describe("Gemini requests", () => {
  it("reaches Gemini models on any relay, and Google's own endpoints", () => {
    expect(isGeminiTarget("https://api.gmi-serving.com/v1", "google/gemini-3.8-flash")).toBe(true);
    expect(isGeminiTarget("https://openrouter.ai/api/v1", "google/gemini-4-neon")).toBe(true);
    expect(isGeminiTarget("https://generativelanguage.googleapis.com/v1beta/openai", "anything")).toBe(true);
    expect(isGeminiTarget("https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/l/endpoints/openapi", "x")).toBe(true);
    expect(isGeminiTarget("https://api.gmi-serving.com/v1", "openai/gpt-6-astra")).toBe(false);
    expect(isGeminiTarget("https://api.openai.com/v1", "gpt-6.2-astra")).toBe(false);
  });

  it("never sends reasoning text back, and keeps OpenRouter's reasoning details", () => {
    const body = geminiChatRequest({
      model: "google/gemini-3.8-flash",
      messages: [{ role: "assistant", content: "x", reasoning_content: "thinking", reasoning: "thinking", reasoning_details: [{ type: "reasoning.encrypted" }] }],
    });
    expect(body.messages).toEqual([{ role: "assistant", content: "x", reasoning_details: [{ type: "reasoning.encrypted" }] }]);
  });

  it("keeps a thought signature on the call that carried it", () => {
    const calls = new ChatToolCalls();
    calls.add([{ id: "function-call-1", type: "function", function: { name: "lookup", arguments: "{}" }, extra_content: { google: { thought_signature: "sig-A" } } }], true);
    calls.add([{ id: "function-call-2", type: "function", function: { name: "lookup", arguments: "{}" } }], true);
    expect(calls.finish("tool_calls", false)).toEqual([
      { id: "function-call-1", type: "function", function: { name: "lookup", arguments: "{}" }, extra_content: { google: { thought_signature: "sig-A" } } },
      { id: "function-call-2", type: "function", function: { name: "lookup", arguments: "{}" } },
    ]);
  });

  it("reads Google's error, which arrives wrapped in an array", () => {
    const body = JSON.stringify([{ error: { code: 400, message: "Invalid JSON payload received. Unknown name \"reasoning_content\" at 'messages[1]': Cannot find field.", status: "INVALID_ARGUMENT" } }]);
    expect(httpErrorDetail(body)).toMatch(/^Invalid JSON payload received/);
    expect(rejectsReasoningReplay(400, body)).toBe(true);
  });
});

// One MCP server whose tools carry what real servers send: JSON Schema keywords Gemini refuses, and a tool with no arguments.
const MCP_SCRIPT = `
import { createInterface } from "node:readline";
const schema = ${JSON.stringify(MESSY_SCHEMA)};
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") reply(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
  else if (request.method === "tools/list") reply(request.id, { tools: [
    { name: "lookup", description: "Synthetic lookup", inputSchema: schema },
    { name: "ping", description: "Synthetic ping", inputSchema: { type: "object", properties: {} } },
  ] });
  else if (request.method === "tools/call") reply(request.id, { content: [{ type: "text", text: "looked up " + request.params.arguments.city }] });
  else if (request.id !== undefined && request.method === "ping") reply(request.id, {});
});
`;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function refuse(response: ServerResponse, message: string) {
  response.writeHead(400, { "content-type": "application/json" });
  response.end(JSON.stringify([{ error: { code: 400, message, status: "INVALID_ARGUMENT" } }]));
}

function stream(response: ServerResponse, delta: Json, finish: string) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  response.end("data: [DONE]\n\n");
}

/** Gemini 3's rules for a request: a schema it can read, and the signature it gave back on the call that carried it. */
function geminiRefusal(body: { messages: Json[]; tools?: Array<{ function: { name: string; parameters?: unknown } }> }, signature: string): string | null {
  for (const [index, tool] of (body.tools ?? []).entries()) {
    if (tool.function.parameters === undefined) continue;
    const problems = schemaProblems(tool.function.parameters, `tools[${index}].function_declarations[0].parameters`, true);
    if (problems.length) return problems[0]!;
  }
  for (const [index, message] of body.messages.entries()) {
    if ("reasoning_content" in message) return `Invalid JSON payload received. Unknown name "reasoning_content" at 'messages[${index}]': Cannot find field.`;
    const calls = message.tool_calls as Array<{ extra_content?: { google?: { thought_signature?: string } } }> | undefined;
    if (calls?.length && calls[0]!.extra_content?.google?.thought_signature !== signature) {
      return `Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly. Additional data, function call \`default_api:lookup\` , position ${index}.`;
    }
  }
  return null;
}

async function geminiFixture() {
  const directory = mkdtempSync(join(tmpdir(), "fluffybot-gemini-"));
  const requests: Array<{ messages: Json[]; tools?: Array<{ function: { name: string; parameters?: unknown } }> }> = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.setHeader("content-type", "application/json");
      response.end('{"data":[]}');
      return;
    }
    let data = "";
    for await (const part of request) data += part.toString();
    const body = JSON.parse(data);
    requests.push(body);
    const refusal = geminiRefusal(body, "sig-A");
    if (refusal) return refuse(response, refusal);
    if (requests.length === 1) {
      const call = { id: "function-call-1", type: "function", function: { name: "fixture_lookup", arguments: '{"city":"https://example.com"}' }, extra_content: { google: { thought_signature: "sig-A" } } };
      return stream(response, { role: "assistant", tool_calls: [call] }, "tool_calls");
    }
    stream(response, { role: "assistant", content: "Done." }, "stop");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind TCP");
  const helper = join(directory, "mcp.mjs");
  writeFileSync(helper, MCP_SCRIPT);
  const instance = await OpenAICompatDriver.create({
    instanceId: randomUUID(), displayName: "Gemini fixture", enabled: true,
    config: { url: `http://127.0.0.1:${address.port}/v1`, apiKeyEnv: "FIXTURE_GEMINI_KEY" },
    environment: { FIXTURE_GEMINI_KEY: "fixture-key" },
  });
  const recorder = recordEvents(instance.adapter);
  cleanups.push(async () => {
    recorder.stop();
    await instance.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await removeTempDir(directory);
  });
  const integrations: SendTurnInput["integrations"] = { custom: { fixture: { command: process.execPath, args: [helper], env: {} } } };
  return { instance, recorder, requests, integrations };
}

describe("a Gemini turn with tools", () => {
  it("sends schemas Gemini reads and echoes the thought signature on the next step", async () => {
    const f = await geminiFixture();
    await f.instance.adapter.sendTurn({
      threadId: randomUUID(), text: "Look up the city.", model: "google/gemini-3.8-flash", integrations: f.integrations, approvalMode: "full",
    });
    const completed = await f.recorder.until((event) => event.type === "turn.completed", 20_000);
    const errors = f.recorder.events.filter((event) => event.type === "runtime.error");
    expect(errors).toEqual([]);
    expect(completed).toMatchObject({ ok: true });
    expect(f.requests).toHaveLength(2);
    expect(f.requests[0]!.tools?.find((tool) => tool.function.name === "fixture_ping")?.function).not.toHaveProperty("parameters");
    expect(f.requests[1]!.messages).toContainEqual(expect.objectContaining({
      role: "assistant",
      tool_calls: [expect.objectContaining({ id: "function-call-1", extra_content: { google: { thought_signature: "sig-A" } } })],
    }));
  });
});
