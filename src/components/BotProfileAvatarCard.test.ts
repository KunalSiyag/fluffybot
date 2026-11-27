import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { StoreProvider, type Bot } from "@/state/store";
import { MASCOT_BODY_IDS, MASCOT_BODIES } from "../../shared/mascot-bodies";
import { HALLOWEEN_BODIES, HALLOWEEN_BODY_IDS } from "../../shared/halloween-bodies";
import { BotProfileAvatarCard } from "./BotProfileAvatarCard";

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot-1",
    threadId: "thread-1",
    name: "Maus",
    title: "Maus",
    description: "",
    notifications: false,
    color: "green",
    unread: false,
    modelSelection: { instanceId: "local", model: "test-model" },
    messages: [],
    ...overrides,
  };
}

function renderCard(bot: Bot) {
  return renderToStaticMarkup(
    createElement(
      StoreProvider,
      null,
      createElement(BotProfileAvatarCard, {
        bot,
        activeState: "idle",
        mascotMotion: null,
        onPatch: vi.fn(),
      }),
    ),
  );
}

describe("BotProfileAvatarCard look picker", () => {
  it("renders one option per look, labeled by its name", () => {
    const markup = renderCard(makeBot());

    expect(markup).toContain(">Look<");
    for (const id of MASCOT_BODY_IDS) {
      expect(markup).toContain(`aria-label="Use the ${MASCOT_BODIES[id].name} look"`);
    }
  });

  it("offers the Halloween bodies in their own row", () => {
    const markup = renderCard(makeBot({ mascotBody: "witch" }));

    expect(markup).toContain(">Halloween<");
    for (const id of HALLOWEEN_BODY_IDS) {
      expect(markup).toContain(`aria-label="Use the ${HALLOWEEN_BODIES[id].name} look"`);
    }
    expect(markup).toContain(`aria-pressed="true" aria-label="Use the ${HALLOWEEN_BODIES.witch.name} look"`);
  });

  it("marks the current look pressed and the rest unpressed, defaulting to Fluffy", () => {
    const markup = renderCard(makeBot());

    expect(markup).toContain(`aria-pressed="true" aria-label="Use the ${MASCOT_BODIES.cursor.name} look"`);
    expect(markup).toContain(`aria-pressed="false" aria-label="Use the ${MASCOT_BODIES.star.name} look"`);
  });

  it("reflects an explicitly chosen look", () => {
    const markup = renderCard(makeBot({ mascotBody: "star" }));

    expect(markup).toContain(`aria-pressed="true" aria-label="Use the ${MASCOT_BODIES.star.name} look"`);
    expect(markup).toContain(`aria-pressed="false" aria-label="Use the ${MASCOT_BODIES.cursor.name} look"`);
  });

  it("offers zoom and drag framing for a custom image", () => {
    const markup = renderCard(makeBot({
      avatarUrl: "/api/attachments/cat.webp",
      avatarCrop: "circle",
      avatarZoom: 1.5,
    }));
    expect(markup).toContain('aria-label="Zoom avatar"');
    expect(markup).toContain("Drag the picture to reposition it");
    expect(markup).toContain("150%");
    expect(markup).toContain("Reset framing");
  });

  it("hides zoom controls for the mascot", () => {
    const markup = renderCard(makeBot());
    expect(markup).not.toContain('aria-label="Zoom avatar"');
  });

  it("hides the look picker for flat crops that have no mascot to wear one", () => {
    const markup = renderCard(makeBot({ avatarCrop: "circle" }));

    expect(markup).not.toContain(">Look<");
    expect(markup).not.toContain(`aria-label="Use the ${MASCOT_BODIES.cursor.name} look"`);
  });

  it("hides the look picker for every flat crop, not just circle", () => {
    for (const crop of ["rounded", "square"] as const) {
      const markup = renderCard(makeBot({ avatarCrop: crop }));

      expect(markup).not.toContain(">Look<");
    }
  });
});

describe("BotProfileAvatarCard coat picker", () => {
  const pressed = (markup: string, coat: "snow" | "night") =>
    new RegExp(`data-avatar-face-color="${coat}" aria-pressed="(true|false)"`).exec(markup)?.[1];

  it("offers the Snow and Night coats under Coat, with Snow pressed for a bot that never chose", () => {
    const markup = renderCard(makeBot());

    expect(markup).toContain(">Coat<");
    expect(markup.match(/data-avatar-face-color="\w+"/g)).toEqual(['data-avatar-face-color="snow"', 'data-avatar-face-color="night"']);
    expect(markup).toMatch(/data-avatar-face-color="snow"[^>]*>Snow</);
    expect(markup).toMatch(/data-avatar-face-color="night"[^>]*>Night</);
    expect(pressed(markup, "snow")).toBe("true");
    expect(pressed(markup, "night")).toBe("false");
  });

  it("shows a stored black as Night and a stored white as Snow", () => {
    expect(pressed(renderCard(makeBot({ mascotFaceColor: "black" })), "night")).toBe("true");
    expect(pressed(renderCard(makeBot({ mascotFaceColor: "black" })), "snow")).toBe("false");
    expect(pressed(renderCard(makeBot({ mascotFaceColor: "white" })), "snow")).toBe("true");
  });

  it("hides the coat picker for a flat crop", () => {
    expect(renderCard(makeBot({ avatarCrop: "circle" }))).not.toContain("data-avatar-face-color");
  });
});
