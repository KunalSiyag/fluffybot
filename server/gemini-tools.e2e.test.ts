import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControl } from "../scripts/control-fluffybot.ts";

// Schemas as MCP servers write them, with JSON Schema keywords Gemini's function declarations refuse.
const MCP_FIXTURE = `
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', additionalProperties: false,
  properties: {
    content: { type: 'string', minLength: 1, examples: ['verified'] },
    note: { type: ['string', 'null'] },
    level: { type: 'integer', enum: [1, 2], exclusiveMinimum: 0 },
    tags: { type: 'array', maxItems: 3 },
  },
  required: ['content'],
};
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result;
  if (request.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
  else if (request.method === 'tools/list') result = { tools: [
    { name: 'write_file', description: 'Write the disposable verification artifact', inputSchema: schema },
    { name: 'ping', description: 'Answer pong', inputSchema: { type: 'object', properties: {} } },
  ] };
  else if (request.method === 'tools/call' && request.params.name === 'write_file') {
    writeFileSync(process.env.FIXTURE_ARTIFACT, request.params.arguments.content);
    result = { content: [{ type: 'text', text: 'created verification artifact' }] };
  } else result = { content: [{ type: 'text', text: 'pong' }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
});
`;

type Json = Record<string, unknown>;
type ChatRequest = { model: string; messages: Json[]; tools?: Array<{ function: { name: string; description?: string; parameters?: Json } }> };

const SCHEMA_FIELDS = new Set(["type", "format", "description", "enum", "items", "properties", "required", "minimum", "maximum", "minLength", "maxLength", "anyOf", "default"]);
function refusedSchema(node: Json, path: string): string | null {
  for (const key of Object.keys(node)) if (!SCHEMA_FIELDS.has(key)) return `Unknown name "${key}" at '${path}'`;
  if (typeof node.type !== "string" && !node.anyOf) return `${path}.type: must be one type`;
  if (node.type === "array" && !node.items) return `${path}.items: missing field`;
  for (const [name, child] of Object.entries((node.properties as Json | undefined) ?? {})) {
    const refused = refusedSchema(child as Json, `${path}.properties[${name}]`);
    if (refused) return refused;
  }
  return null;
}

it("a GMI-served Gemini model runs MCP tools through the real harness: schemas it accepts, and its thought signature carried back", async () => {
  const requests: ChatRequest[] = [];
  const upstream = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "google/gemini-4-neon" }, { id: "google/gemini-3.8-flash" }, { id: "openai/gpt-6-astra" }] }));
      return;
    }
    if (req.method !== "POST") { res.writeHead(404); res.end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body) as ChatRequest;
    requests.push(request);
    const refuse = (message: string) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify([{ error: { code: 400, message, status: "INVALID_ARGUMENT" } }]));
    };
    for (const tool of request.tools ?? []) {
      const parameters = tool.function.parameters;
      if (parameters && !Object.keys((parameters.properties as Json | undefined) ?? {}).length) return refuse("parameters.properties: should be non-empty for OBJECT type");
      const refused = parameters ? refusedSchema(parameters, `function_declarations[${tool.function.name}].parameters`) : null;
      if (refused) return refuse(refused);
    }
    for (const message of request.messages) {
      const calls = message.tool_calls as Array<{ extra_content?: { google?: { thought_signature?: string } } }> | undefined;
      if (calls?.length && calls[0]!.extra_content?.google?.thought_signature !== "fixture-signature") {
        return refuse("Function call is missing a thought_signature in functionCall parts.");
      }
    }
    const frame = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (request.messages.some((message) => message.role === "tool")) {
      res.end(frame({ content: "The artifact was created." }, "stop") + "data: [DONE]\n\n");
      return;
    }
    const name = request.tools?.find((tool) => tool.function.description?.includes("disposable verification artifact"))?.function.name;
    const call = { id: "function-call-1", type: "function", function: { name, arguments: '{"content":"verified"}' }, extra_content: { google: { thought_signature: "fixture-signature" } } };
    res.end(frame({ role: "assistant", tool_calls: [call] }, "tool_calls") + "data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("fixture provider address missing");
  const fixture = await launchVerificationServer().catch(async (error) => {
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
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
    expect(response.ok, JSON.stringify(result)).toBe(true);
    return result;
  };
  try {
    await api("PATCH", "/api/config", { openaiCompat: { key: "synthetic-fixture-key", url: `http://127.0.0.1:${address.port}/v1`, model: "google/gemini-3.8-flash" } });
    await api("POST", "/api/instances/openaiCompat/refresh-models", {});
    const listed = (await api("GET", "/api/instances?fresh=1")).instances.find((item: any) => item.instanceId === "openaiCompat");
    expect(listed.models.options.map((option: any) => option.id)).toEqual(expect.arrayContaining(["google/gemini-4-neon", "google/gemini-3.8-flash"]));

    const mcpScript = join(fixture.info.dataDir, "gemini-mcp.mjs");
    const artifact = join(fixture.info.dataDir, "gemini-artifact.txt");
    writeFileSync(mcpScript, MCP_FIXTURE);
    for (const starter of (await api("GET", "/api/bots")).bots) await api("PATCH", `/api/bots/${starter.id}`, { mcpServers: [] });
    await api("POST", "/api/mcp/servers", { name: "geminifix", command: process.execPath, args: [mcpScript], env: { FIXTURE_ARTIFACT: artifact }, enabled: true });
    await api("PATCH", "/api/mcp/servers/geminifix", { enabled: true });
    const { bot } = await control(["new-bot", "--name", "Gemini tools"]);
    await control(["set-model", "--bot", bot.id, "--instance", "openaiCompat", "--model", "google/gemini-3.8-flash"]);
    await api("PATCH", `/api/bots/${bot.id}`, { mcpServers: ["geminifix"], approvalMode: "ask" });
    expect((await control(["send", "--bot", bot.id, "--task", bot.activeTaskId, "--text", "Write the verification artifact."])).success).toBe(true);
    const wait = () => control(["wait", "--bot", bot.id, "--task", bot.activeTaskId, "--timeout", "20"]);
    expect((await wait()).status).toBe("needs-user");
    const current = (await api("GET", "/api/bots")).bots.find((item: any) => item.id === bot.id);
    const card = current.messages.find((message: any) => message.card?.requestId && !message.card.answered)?.card;
    await api("POST", `/api/bots/${bot.id}/respond`, { threadId: bot.activeTaskId, requestId: card.requestId, behavior: "allow" });
    const settled = await wait();
    expect(settled.status, JSON.stringify(settled)).toBe("settled");
    expect(readFileSync(artifact, "utf8")).toBe("verified");
    expect(requests).toHaveLength(2);
    expect(requests[0]!.tools?.find((tool) => tool.function.name === "geminifix_ping")?.function).not.toHaveProperty("parameters");
    expect(requests[1]!.messages.findLast((message) => message.role === "assistant")).toMatchObject({
      tool_calls: [{ id: "function-call-1", extra_content: { google: { thought_signature: "fixture-signature" } } }],
    });
    evidence.push({ requests: requests.length, artifactExists: existsSync(artifact), status: settled.status });
  } finally {
    const evidencePath = `${fixture.info.logPath}.gemini-tools.json`;
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.info(JSON.stringify({ evidencePath }));
    await fixture.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}, 120_000);
