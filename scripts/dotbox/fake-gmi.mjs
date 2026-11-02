// A stand-in for GMI's OpenAI-compatible inference API, for local end-to-end tests without a key.
import { createServer } from "node:http";

const port = Number(process.env.FAKE_GMI_PORT ?? 18080);
const seen = [];

const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, "http://x");
  seen.push({ method: req.method, path: url.pathname, auth: Boolean(req.headers.authorization) });
  if (url.pathname.endsWith("/models")) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ object: "list", data: [{ id: "x-ai/grok-4.5", object: "model", context_length: 131072 }] }));
  }
  if (url.pathname === "/__seen") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(seen));
  }
  if (!url.pathname.endsWith("/chat/completions")) {
    res.writeHead(404);
    return res.end();
  }
  const body = JSON.parse(raw || "{}");
  // FAKE_GMI_CALL_TOOL=<suffix>: when a tool ending in it is offered, call it once, then answer with what it returned.
  const wanted = process.env.FAKE_GMI_CALL_TOOL;
  const offered = (body.tools ?? []).map((t) => t.function?.name).find((name) => wanted && name?.endsWith(wanted));
  const lastMessage = body.messages?.at(-1);
  if (offered && lastMessage?.role !== "tool") {
    seen.push({ model: body.model, called: offered });
    const call = { index: 0, id: "call_fake_1", type: "function", function: { name: offered, arguments: "{}" } };
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion", model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: call.id, type: "function", function: call.function }] }, finish_reason: "tool_calls" }] }));
  }
  if (lastMessage?.role === "tool") {
    const result = typeof lastMessage.content === "string" ? lastMessage.content : JSON.stringify(lastMessage.content);
    body.messages.push({ role: "user", content: `TOOL RESULT: ${result.slice(0, 300)}` });
  }
  const last = [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
  const words = typeof last?.content === "string" ? last.content : (last?.content ?? []).map((p) => p.text ?? "").join(" ");
  const tools = (body.tools ?? []).map((t) => t.function?.name).filter(Boolean);
  const reply = `Fake GMI (${body.model}) heard: "${words.slice(-200)}". Tools offered: ${tools.length}.`;
  seen.push({ model: body.model, tools });
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const id = "chatcmpl-fake";
    for (const piece of reply.match(/.{1,12}/g)) {
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 30));
    }
    res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } })}\n\n`);
    res.write("data: [DONE]\n\n");
    return res.end();
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion", model: body.model,
    choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }));
});
server.listen(port, "127.0.0.1", () => console.log(`fake GMI on ${port}`));
