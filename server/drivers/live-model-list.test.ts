import { createServer } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenAICompatDriver } from "./openai-compat.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function modelServer() {
  const served = { ids: [] as string[], up: false, calls: 0 };
  const server = createServer((request, response) => {
    if (request.url !== "/v1/models") { response.writeHead(404); response.end(); return; }
    served.calls += 1;
    if (!served.up) { response.writeHead(503); response.end(); return; }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: served.ids.map((id) => ({ id })) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind TCP");
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { served, url: `http://127.0.0.1:${address.port}/v1` };
}

async function provider(url: string) {
  const instance = await OpenAICompatDriver.create({
    instanceId: "gmi", displayName: "GMI", enabled: true,
    config: { url, apiKeyEnv: "FIXTURE_LIST_KEY", model: "openai/gpt-6-astra" },
    environment: { FIXTURE_LIST_KEY: "fixture-key" },
  });
  cleanups.push(() => instance.dispose());
  return instance;
}

const ids = (instance: { models: { options: Array<{ id: string }> } }) => instance.models.options.map((option) => option.id);

describe("a provider's live model list", () => {
  it("is fetched again when the app refreshes after the first fetch failed", async () => {
    const { served, url } = await modelServer();
    const instance = await provider(url);
    await vi.waitFor(() => expect(served.calls).toBe(1));
    expect(ids(instance)).not.toContain("google/gemini-4-neon");

    served.up = true;
    served.ids = ["openai/gpt-6-astra", "google/gemini-4-neon", "anthropic/claude-sonnet-5"];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);
    await instance.snapshot();

    expect(served.calls).toBe(2);
    expect(ids(instance)).toEqual(["openai/gpt-6-astra", "google/gemini-4-neon", "anthropic/claude-sonnet-5"]);
  });

  it("is not fetched again on every status read", async () => {
    const { served, url } = await modelServer();
    served.up = true;
    served.ids = ["openai/gpt-6-astra"];
    const instance = await provider(url);
    await vi.waitFor(() => expect(served.calls).toBe(1));
    await instance.snapshot();
    await instance.snapshot();
    void instance.models;
    expect(served.calls).toBe(1);
  });

  it("is read again in the background once it is old", async () => {
    const { served, url } = await modelServer();
    served.up = true;
    served.ids = ["openai/gpt-6-astra"];
    const instance = await provider(url);
    await vi.waitFor(() => expect(served.calls).toBe(1));
    await instance.refreshModels!();
    expect(served.calls).toBe(2);

    served.ids = ["openai/gpt-6-astra", "google/gemini-4-carbon"];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 9 * 60_000);
    void instance.models;
    expect(served.calls).toBe(2);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    void instance.models;
    await vi.waitFor(() => expect(ids(instance)).toContain("google/gemini-4-carbon"));
  });
});
