import { describe, expect, it } from "vitest";

import { FLUFFY_LOOKS } from "./fluffy.ts";
import { DEFAULT_MASCOT_BODY, MASCOT_BODIES, MASCOT_BODY_IDS, botMascotBody, mascotBodySchema } from "./mascot-bodies.ts";

describe("mascot bodies", () => {
  it("keeps the ten ids bots have stored, in the picker's order", () => {
    expect(MASCOT_BODY_IDS).toEqual(["cursor", "blob", "circle", "squircle", "capsule", "drop", "shield", "hexagon", "diamond", "star"]);
    expect(DEFAULT_MASCOT_BODY).toBe("cursor");
  });

  it("has one entry per id, named after the look it draws", () => {
    expect(Object.keys(MASCOT_BODIES)).toEqual([...MASCOT_BODY_IDS]);
    for (const id of MASCOT_BODY_IDS) expect(MASCOT_BODIES[id]).toEqual({ id, name: FLUFFY_LOOKS[id].name });
    expect(MASCOT_BODY_IDS.map((id) => MASCOT_BODIES[id].name)).toEqual([
      "Fluffy", "Snowy", "Cub", "Patch", "Spaniel", "Blaze", "Bandit", "Scout", "Comet", "Flop",
    ]);
  });

  it("reads a known id as it is and anything else as the default", () => {
    expect(botMascotBody("blob")).toBe("blob");
    expect(botMascotBody("hexagram")).toBe("cursor");
    expect(botMascotBody(undefined)).toBe("cursor");
    expect(botMascotBody(null)).toBe("cursor");
    expect(botMascotBody(42)).toBe("cursor");
    expect(mascotBodySchema.safeParse("star").success).toBe(true);
    expect(mascotBodySchema.safeParse("nope").success).toBe(false);
  });
});
