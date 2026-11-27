import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readConfig } from "./config.ts";
import { AccessPolicy, RateLimiter } from "./policy.ts";
import { withBotsCache, type FluffyBotApi } from "./fluffybot-api.ts";
import { cardMessage, chunkText, MAX_CHUNKS, MAX_CONTENT } from "./render.ts";
import { DEFAULT_STATE_PATH, fileLinkStore, memoryLinkStore } from "./state.ts";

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

describe("chunkText on hostile input", () => {
  it("terminates on a fence whose opening line fills a whole message", () => {
    for (const fence of [1892, 1895, 1896, 1900, 5000]) {
      const chunks = chunkText(`\`\`\`${"a".repeat(fence)}\n${"b".repeat(5000)}`);
      expect(chunks.length).toBeLessThanOrEqual(MAX_CHUNKS);
      for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(2000);
    }
  });

  it("sends at most MAX_CHUNKS messages and points to FluffyBot for the rest", () => {
    const chunks = chunkText("word ".repeat(20_000));
    expect(chunks).toHaveLength(MAX_CHUNKS);
    expect(chunks.at(-1)).toMatch(/Open this conversation in FluffyBot/);
  });
});

describe("withBotsCache", () => {
  it("asks the server once per interval however many followers poll", async () => {
    let calls = 0;
    let now = 0;
    const api = withBotsCache({ bots: async () => { calls += 1; return []; } } as unknown as FluffyBotApi, 1000, () => now);
    await Promise.all([api.bots(), api.bots(), api.bots()]);
    expect(calls).toBe(1);
    now = 1000;
    await api.bots();
    expect(calls).toBe(2);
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

  it("refuses a public bot that is the owners' computer bot", () => {
    expect(() => readConfig({ ...env, FLUFFYBOT_DISCORD_BOT_ID: "b1", FLUFFYBOT_PUBLIC_BOT_ID: "b1" })).toThrow(/separate bot/);
  });

  it("refuses plain http to another computer, and a setup with no owner", () => {
    expect(() => readConfig({ ...env, FLUFFYBOT_URL: "http://fluffybot.example.com" })).toThrow(/https/);
    expect(readConfig({ ...env, FLUFFYBOT_URL: "https://fluffybot.example.com/" }).serverUrl).toBe("https://fluffybot.example.com");
    expect(() => readConfig({ ...env, DISCORD_OWNER_IDS: "" })).toThrow(/DISCORD_OWNER_IDS/);
  });

  it("reads the settings a setup made before the rename names", () => {
    expect(() => readConfig({ ...env, DOTBOX_BOT_ID: "b1", DOTBOX_PUBLIC_BOT_ID: "b1" })).toThrow(/separate bot/);
    expect(() => readConfig({ ...env, OPENMAUSBOT_URL: "http://dotbox.example.com" })).toThrow(/https/);
    expect(readConfig({ ...env, OPENMAUSBOT_URL: "https://dotbox.example.com/" }).serverUrl).toBe("https://dotbox.example.com");
    expect(readConfig({ ...env, OMB_PORT: "8123" }).serverUrl).toBe("http://127.0.0.1:8123");
    expect(readConfig({ ...env, OPENMAUSBOT_URL: "https://old.example.com", FLUFFYBOT_URL: "https://new.example.com" }).serverUrl).toBe("https://new.example.com");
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

describe("fileLinkStore", () => {
  it("moves the state an earlier version kept in .dotbox/discord-state.json to the default place, and keeps every link", () => {
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), "fluffybot-discord-state-"));
    try {
      process.chdir(dir);
      const link = { botId: "b1", threadId: "t1", audience: "owner" as const, mode: "pixel" as const, createdAt: 1 };
      mkdirSync(".dotbox");
      writeFileSync(join(".dotbox", "discord-state.json"), JSON.stringify({ version: 1, links: { d1: link } }));
      expect(fileLinkStore(DEFAULT_STATE_PATH).get("d1")).toEqual(link);
      expect(JSON.parse(readFileSync(join(dir, ".fluffybot", "discord-state.json"), "utf8")).links.d1).toEqual(link);
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
