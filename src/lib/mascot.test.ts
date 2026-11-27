import { describe, expect, it } from "vitest";

import { t } from "./i18n";
import { colorSwatch, BOT_COLOR_LABEL, BOT_COLOR_NAMES, BOT_COLORS, MASCOT_STATES, moodForState, stateForBot } from "./mascot";
import { FLUFFYBOT_INDIGO, FLUFFY_COLORS, FLUFFY_POSES } from "../../shared/fluffy";

describe("stateForBot", () => {
  it("still alerts on a failed tool call when a digest receipt follows it", () => {
    expect(stateForBot({
      name: "Atlas",
      messages: [
        { kind: "activity", tool: { ok: false } },
        { kind: "digest" },
      ],
    })).toBe("alerting");
  });

  it("keeps reading a pending card as curious behind a receipt", () => {
    expect(stateForBot({ name: "Atlas", messages: [{ kind: "options" }, { kind: "digest" }] })).toBe("curious");
  });

  it("still alerts on a failed tool call when a live call's record follows it", () => {
    expect(stateForBot({
      name: "Atlas",
      messages: [
        { kind: "activity", tool: { ok: false } },
        { kind: "call" },
      ],
    })).toBe("alerting");
    expect(stateForBot({
      name: "Atlas",
      messages: [
        { kind: "activity", tool: { ok: false } },
        { kind: "digest" },
        { kind: "call" },
      ],
    })).toBe("alerting");
  });

  it("keeps reading a pending card as curious behind a live call's record", () => {
    expect(stateForBot({ name: "Atlas", messages: [{ kind: "options" }, { kind: "call" }] })).toBe("curious");
  });

  it("puts a pinned expression, then a failure, work and unread news ahead of the bot's role", () => {
    const coder = { name: "Dev", title: "Coding partner" };
    expect(stateForBot({ ...coder, mascotExpression: "sleeping", busy: true })).toBe("sleeping");
    expect(stateForBot({ ...coder, busy: true, unread: true })).toBe("working");
    expect(stateForBot({ ...coder, unread: true })).toBe("notifying");
    expect(stateForBot(coder)).toBe("proud");
  });

  it("reads a resting bot's role from its name, title and description", () => {
    const resting = (title: string) => stateForBot({ name: "Atlas", title });
    expect(resting("Software engineer")).toBe("proud");
    expect(resting("Researcher")).toBe("curious");
    expect(resting("Growth marketing")).toBe("excited");
    expect(resting("Overnight batch runner")).toBe("drowsy");
    expect(resting("Uptime monitor")).toBe("curious");
    expect(resting("Legal reviewer")).toBe("curious");
    expect(resting("Illustration and story")).toBe("playful");
    expect(resting("Customer support")).toBe("happy");
    expect(resting("Bookkeeper")).toBe("idle");
    expect(stateForBot({ name: "Atlas", description: "Helps with onboarding" })).toBe("happy");
  });
});

describe("moodForState", () => {
  it("gives every state a mood Fluffy can pose", () => {
    for (const state of MASCOT_STATES) expect(FLUFFY_POSES[moodForState(state)], state).toBeDefined();
  });

  it("shows unread news and failures as alert, and rest as sleep", () => {
    expect(moodForState("notifying")).toBe("alert");
    expect(moodForState("alerting")).toBe("alert");
    expect(moodForState("drowsy")).toBe("sleeping");
    expect(moodForState("celebrate")).toBe("happy");
    expect(moodForState("idle")).toBe("idle");
  });
});

describe("silver", () => {
  it("is a colour every picker offers, drawn at #A8ADB4 and named Silver", () => {
    expect(BOT_COLOR_NAMES).toContain("silver");
    expect(BOT_COLORS.silver).toBe("#A8ADB4");
    expect(t(BOT_COLOR_LABEL.silver)).toBe("Silver");
  });
});

describe("chrome", () => {
  it("is a colour every picker offers, named Indigo, whose swatch is the brand's flat indigo", () => {
    expect(BOT_COLOR_NAMES).toContain("chrome");
    expect(t(BOT_COLOR_LABEL.chrome)).toBe("Indigo");
    expect(colorSwatch("chrome")).toBe(FLUFFYBOT_INDIGO);
    expect(colorSwatch("blue")).toBe(FLUFFY_COLORS.blue);
  });
});
