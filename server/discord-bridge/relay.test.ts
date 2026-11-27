import { describe, expect, it } from "vitest";

import type { WireBot, WireMessage } from "../../shared/wire.ts";
import type { CardAnswer, FluffyBotApi } from "./fluffybot-api.ts";
import { followRequest, outgoingText, requestWindow, sendIdFor, type Outcome, type PendingCard, type Progress, type Sink } from "./relay.ts";

const msg = (partial: Partial<WireMessage> & Pick<WireMessage, "id" | "role" | "kind">): WireMessage => partial as WireMessage;

/** A FluffyBot server whose conversation advances one scripted frame per poll. */
function scriptedApi(frames: Array<{ messages: WireMessage[]; busy: boolean }>) {
  let poll = 0;
  const responses: CardAnswer[] = [];
  const frame = () => frames[Math.min(poll, frames.length - 1)]!;
  const api: FluffyBotApi = {
    bots: async () => [{ id: "b1", tasks: [{ threadId: "t1", busy: frame().busy }] } as unknown as WireBot],
    createTask: async () => ({ threadId: "t1" }),
    send: async () => undefined,
    messages: async () => {
      const current = frame();
      poll += 1;
      return { messages: current.messages, activeLeafId: current.messages.at(-1)?.id ?? null };
    },
    respond: async (_thread, answer) => void responses.push(answer),
    interrupt: async () => undefined,
    image: async (_thread, id) => ({ bytes: Buffer.from(`png:${id}`), mime: "image/png" }),
    attachment: async () => null,
    mintPairingCode: async () => ({ code: "AAAA-BBBB-CCCC", expiresAt: Date.now() + 300_000, url: null }),
  };
  return { api, responses };
}

function recordingSink() {
  const events: Array<{ type: string; value: unknown }> = [];
  const sink: Sink = {
    progress: async (value: Progress) => void events.push({ type: "progress", value }),
    card: async (value: PendingCard) => void events.push({ type: "card", value }),
    reply: async (text, pictures) => void events.push({ type: "reply", value: { text, pictures: pictures.map((p) => p.name) } }),
    finished: async (outcome: Outcome, note?: string) => void events.push({ type: "finished", value: { outcome, note } }),
  };
  return { sink, events };
}

const fast = { pollMs: 1, followMs: 60_000, sleep: async () => undefined };
const user = msg({ id: "u1", role: "user", kind: "text", text: "find flights", sendId: "discord-123456789012" });

describe("followRequest", () => {
  it("reports steps, then the final reply with the last screen, then done", async () => {
    const { api } = scriptedApi([
      { busy: true, messages: [user] },
      { busy: true, messages: [user, msg({ id: "a1", role: "bot", kind: "activity", text: "Opening google.com/flights" })] },
      { busy: true, messages: [user, msg({ id: "a1", role: "bot", kind: "activity", text: "Opening google.com/flights" }),
        msg({ id: "s1", role: "bot", kind: "screen", hasImage: true } as never)] },
      { busy: false, messages: [user, msg({ id: "a1", role: "bot", kind: "activity", text: "Opening google.com/flights" }),
        msg({ id: "s1", role: "bot", kind: "screen", hasImage: true } as never),
        msg({ id: "r1", role: "bot", kind: "text", text: "Cheapest is ₹4,210 on IndiGo.", turnTerminal: true, turnSucceeded: true })] },
    ]);
    const { sink, events } = recordingSink();
    const outcome = await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, fast);
    expect(outcome).toBe("done");
    expect(events.filter((e) => e.type === "progress").map((e) => (e.value as Progress).step)).toContain("Opening google.com/flights");
    expect(events.find((e) => e.type === "reply")?.value).toEqual({ text: "Cheapest is ₹4,210 on IndiGo.", pictures: ["screen.png"] });
    expect(events.at(-1)).toEqual({ type: "finished", value: { outcome: "done", note: undefined } });
  });

  it("shows an approval card once and keeps following until it is answered", async () => {
    const card = msg({ id: "c1", role: "bot", kind: "options", card: { requestId: "req-1", tool: "exec", title: "Run a command", subtitle: "rm -rf /tmp/x", options: ["Allow", "Deny"] } as never });
    const answered = { ...card, card: { ...card.card!, answered: "Allow" } } as WireMessage;
    const { api } = scriptedApi([
      { busy: true, messages: [user, card] },
      { busy: true, messages: [user, card] },
      { busy: false, messages: [user, answered, msg({ id: "r1", role: "bot", kind: "text", text: "Cleaned up.", turnTerminal: true })] },
    ]);
    const { sink, events } = recordingSink();
    expect(await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, fast)).toBe("done");
    const cards = events.filter((e) => e.type === "card").map((e) => e.value as PendingCard);
    expect(cards).toEqual([{ threadId: "t1", requestId: "req-1", kind: "approval", title: "Run a command", subtitle: "rm -rf /tmp/x", options: ["Allow", "Deny"], tool: "exec" }]);
    expect(events.some((e) => e.type === "progress" && (e.value as Progress).phase === "waiting")).toBe(true);
  });

  it("does not send words that may still be streaming", async () => {
    const partial = msg({ id: "r1", role: "bot", kind: "text", text: "Cheap" });
    const { api } = scriptedApi([
      { busy: true, messages: [user, partial] },
      { busy: false, messages: [user, { ...partial, text: "Cheapest is X.", turnTerminal: true }] },
    ]);
    const { sink, events } = recordingSink();
    await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, fast);
    expect(events.filter((e) => e.type === "reply").map((e) => (e.value as { text: string }).text)).toEqual(["Cheapest is X."]);
  });

  it("keeps following a long turn after its message scrolls out of the page", async () => {
    const steps = Array.from({ length: 80 }, (_, i) => msg({ id: `a${i}`, role: "bot", kind: "activity", text: `step ${i}` }));
    const card = msg({ id: "c1", role: "bot", kind: "options", card: { requestId: "late", tool: "click", title: "Click", subtitle: "", options: ["Allow", "Deny"] } as never });
    const { api } = scriptedApi([
      { busy: true, messages: [user, ...steps.slice(0, 5)] },
      { busy: true, messages: [...steps, card] },
      { busy: false, messages: [...steps, { ...card, card: { ...card.card!, answered: "Allow" } } as WireMessage, msg({ id: "r1", role: "bot", kind: "text", text: "Done after 80 steps.", turnTerminal: true })] },
    ]);
    const { sink, events } = recordingSink();
    expect(await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, fast)).toBe("done");
    expect(events.some((e) => e.type === "card" && (e.value as PendingCard).requestId === "late")).toBe(true);
    expect(events.some((e) => e.type === "reply" && (e.value as { text: string }).text === "Done after 80 steps.")).toBe(true);
  });

  it("reports a failed turn", async () => {
    const { api } = scriptedApi([{ busy: false, messages: [user, msg({ id: "r1", role: "bot", kind: "text", text: "The model refused.", turnTerminal: true, turnSucceeded: false })] }]);
    const { sink } = recordingSink();
    expect(await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, fast)).toBe("failed");
  });

  it("gives up following after followMs and says the work goes on", async () => {
    const { api } = scriptedApi([{ busy: true, messages: [user] }]);
    const { sink, events } = recordingSink();
    let clock = 0;
    const outcome = await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink,
      { pollMs: 1, followMs: 100, now: () => clock, sleep: async () => void (clock += 60) });
    expect(outcome).toBe("timeout");
    expect((events.at(-1)!.value as { note: string }).note).toMatch(/keep going/);
  });

  it("stops when aborted", async () => {
    const { api } = scriptedApi([{ busy: true, messages: [user] }]);
    const { sink } = recordingSink();
    const controller = new AbortController();
    controller.abort();
    expect(await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, { ...fast, signal: controller.signal })).toBe("stopped");
  });

  it("ends a turn that stopped without a terminal line", async () => {
    const { api } = scriptedApi([{ busy: false, messages: [user, msg({ id: "a1", role: "bot", kind: "activity", text: "Thinking" })] }]);
    const { sink } = recordingSink();
    expect(await followRequest(api, { botId: "b1", threadId: "t1", sendId: user.sendId! }, sink, fast)).toBe("stopped");
  });
});

describe("requestWindow", () => {
  it("covers the request up to the next thing a person typed", () => {
    const later = msg({ id: "u2", role: "user", kind: "text", text: "and hotels?" });
    const steer = msg({ id: "u1b", role: "user", kind: "text", text: "cheaper please", steered: true } as never);
    const reply = msg({ id: "r1", role: "bot", kind: "text", text: "ok" });
    expect(requestWindow([user, steer, reply, later], user.sendId!)?.map((m) => m.id)).toEqual(["u1b", "r1"]);
    expect(requestWindow([later], user.sendId!)).toBeNull();
  });
});

describe("outgoingText and sendIdFor", () => {
  it("marks desktop-mode messages once", () => {
    expect(outgoingText(" open Thunderbird ", "desktop")).toBe("!desktop open Thunderbird");
    expect(outgoingText("!desktop open Thunderbird", "desktop")).toBe("!desktop open Thunderbird");
    expect(outgoingText("open Thunderbird", "pixel")).toBe("open Thunderbird");
  });

  it("makes a valid, stable FluffyBot sendId from a Discord id", () => {
    expect(sendIdFor("1234567890123456789")).toBe("discord-1234567890123456789");
    expect(sendIdFor("1")).toMatch(/^[A-Za-z0-9_-]{16,80}$/);
    expect(sendIdFor("1")).toBe(sendIdFor("1"));
  });
});
