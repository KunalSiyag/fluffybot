import { afterEach, expect, it, vi } from "vitest";
import { OpenAICompatDriver } from "./openai-compat.ts";
import { recordEvents } from "../testing/events.ts";

const MODEL = "fixture-model";
afterEach(() => { vi.unstubAllGlobals(); });

async function turnUsage(usage: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async (input) => {
    if (String(input).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: MODEL }] }));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }], usage })}\n\ndata: [DONE]\n\n`);
  }));
  const inst = await OpenAICompatDriver.create({ instanceId: "test", displayName: "Fixture", enabled: true,
    config: { url: "https://endpoint.invalid/v1", apiKeyEnv: "TEST_KEY", model: MODEL }, environment: { TEST_KEY: "fixture-key" } });
  const recorder = recordEvents(inst.adapter);
  try {
    await inst.adapter.sendTurn({ threadId: "cache", text: "hello", model: MODEL });
    await recorder.until((event) => event.type === "turn.completed");
    return recorder.events.find((event) => event.type === "thread.token-usage.updated");
  } finally { recorder.stop(); await inst.dispose(); }
}

it("reports the prompt tokens a streamed turn read from the provider's cache", async () => {
  expect(await turnUsage({ prompt_tokens: 100, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 80 } }))
    .toMatchObject({ input: 100, output: 2, cachedInput: 80 });
});

it("leaves cached input out when the provider does not report it", async () => {
  expect(await turnUsage({ prompt_tokens: 100, completion_tokens: 2 })).not.toHaveProperty("cachedInput");
});
