import { describe, expect, it } from "vitest";

import { readConfig } from "./config.ts";
import { AccessPolicy, RateLimiter } from "./policy.ts";
import { cardMessage, chunkText, MAX_CONTENT } from "./render.ts";
import { memoryLinkStore } from "./state.ts";

describe("chunkText", () => {
  it("keeps short replies whole", () => {
    expect(chunkText("hello")).toEqual(["hello"]);
  });

  it("splits long replies under Discord's limit on paragraph boundaries", () => {
    const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${"word ".repeat(20)}`).join("\n\n");
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(2000);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " ").trim());
  });

  it("closes and reopens a code fence that spans chunks", () => {
    const code = Array.from({ length: 200 }, (_, i) => `const line${i} = ${i};`).join("\n");
    const chunks = chunkText(`Here:\n\`\`\`ts\n${code}\n\`\`\`\nDone.`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX_CONTENT + 10);
      expect((chunk.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
    expect(chunks[1]!.startsWith("```ts\n")).toBe(true);
  });
});

describe("cardMessage", () => {
  const base = { threadId: "t1", requestId: "r1", title: "Run a command", subtitle: "ls", options: ["Allow", "Deny"] };

  it("offers Allow and Deny for an approval", () => {
    const { payload, actions } = cardMessage({ ...base, kind: "approval", tool: "exec" }, (i) => `k${i}`);
    expect(actions.map((a) => [a.behavior, a.label])).toEqual([["allow", "Allow"], ["deny", "Deny"]]);
    expect(payload.components).toHaveLength(1);
  });

  it("offers each option of a question as an answer, five per row", () => {
    const options = ["a", "b", "c", "d", "e", "f", "g"];
    const { payload, actions } = cardMessage({ ...base, kind: "question", options }, (i) => `k${i}`);
    expect(actions.map((a) => a.message)).toEqual(options);
    expect(actions.every((a) => a.behavior === "answer")).toBe(true);
    expect(payload.components).toHaveLength(2);
  });

  it("offers no buttons for a review", () => {
    expect(cardMessage({ ...base, kind: "review" }, (i) => `k${i}`).actions).toEqual([]);
  });
});

describe("AccessPolicy", () => {
  const config = { ownerIds: ["111111"], guildIds: ["900000"], rateLimit: 2, rateWindowMs: 1000, publicBotId: "pub" };

  it("sends owners to the owner bot, the public to the public bot, and ignores other servers", () => {
    const policy = new AccessPolicy(config, () => "own");
    expect(policy.admit({ userId: "111111", guildId: "900000", isBot: false })).toEqual({ ok: true, audience: "owner", botId: "own" });
    expect(policy.admit({ userId: "222222", guildId: "900000", isBot: false })).toEqual({ ok: true, audience: "public", botId: "pub" });
    expect(policy.admit({ userId: "222222", guildId: "123456", isBot: false })).toEqual({ ok: false, reason: "ignored" });
    expect(policy.admit({ userId: "222222", guildId: null, isBot: false })).toEqual({ ok: false, reason: "ignored" });
    expect(policy.admit({ userId: "111111", guildId: "900000", isBot: true })).toEqual({ ok: false, reason: "ignored" });
  });

  it("refuses the public when there is no public bot", () => {
    const policy = new AccessPolicy({ ...config, publicBotId: undefined }, () => "own");
    expect(policy.admit({ userId: "222222", guildId: "900000", isBot: false })).toMatchObject({ ok: false, reason: "refused" });
  });

  it("rate limits public mentions per person", () => {
    let now = 0;
    const policy = new AccessPolicy(config, () => "own", () => now);
    const ask = () => policy.admit({ userId: "222222", guildId: "900000", isBot: false }).ok;
    expect([ask(), ask(), ask()]).toEqual([true, true, false]);
    now = 1001;
    expect(ask()).toBe(true);
  });

  it("never rate limits with a limit of 0", () => {
    const limiter = new RateLimiter(0, 1000);
    expect(Array.from({ length: 50 }, () => limiter.take("x")).every(Boolean)).toBe(true);
  });
});

describe("readConfig", () => {
  const env = { DISCORD_BOT_TOKEN: "x", DISCORD_APP_ID: "1", DISCORD_OWNER_IDS: "111111, 222222" };

  it("reads a minimal setup with safe defaults", () => {
    const config = readConfig(env);
    expect(config.ownerIds).toEqual(["111111", "222222"]);
    expect(config.serverUrl).toBe("http://127.0.0.1:8799");
    expect(config.rateLimit).toBe(5);
  });

  it("refuses plain http to another computer, and a setup with no owner", () => {
    expect(() => readConfig({ ...env, OPENMAUSBOT_URL: "http://dotbox.example.com" })).toThrow(/https/);
    expect(readConfig({ ...env, OPENMAUSBOT_URL: "https://dotbox.example.com/" }).serverUrl).toBe("https://dotbox.example.com");
    expect(() => readConfig({ ...env, DISCORD_OWNER_IDS: "" })).toThrow(/DISCORD_OWNER_IDS/);
  });
});

describe("memoryLinkStore", () => {
  it("changes only the mode of an existing link", () => {
    const store = memoryLinkStore();
    expect(store.setMode("d1", "desktop")).toBeUndefined();
    store.set("d1", { botId: "b", threadId: "t", audience: "owner", mode: "pixel", createdAt: 1 });
    expect(store.setMode("d1", "desktop")?.mode).toBe("desktop");
    expect(store.get("d1")?.threadId).toBe("t");
  });
});
