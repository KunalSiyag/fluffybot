import { describe, expect, it } from "vitest";

import {
  FLUFFY_COLORS,
  FLUFFY_LOOKS,
  FLUFFY_POSES,
  fluffyCoat,
  fluffyLook,
  fluffyMarkup,
  fluffyParts,
  fluffySvg,
  fluffyTones,
  type FluffyDrawing,
} from "./fluffy.ts";
import { MASCOT_BODY_IDS } from "./mascot-bodies.ts";

const LAYOUTS = ["tile", "face", "figure"] as const;
const HEX = /^#[0-9a-fA-F]{6}$/;

/** Throws unless `xml` is balanced tags with quoted, unrepeated attributes and no text between them. */
function elementsOf(xml: string): Array<{ name: string; attributes: Record<string, string> }> {
  const elements: Array<{ name: string; attributes: Record<string, string> }> = [];
  const open: string[] = [];
  let rest = xml;
  while (rest) {
    const tag = /^<(\/?)([A-Za-z][\w-]*)((?:\s+[\w:-]+="[^"<&]*")*)\s*(\/?)>/.exec(rest);
    if (!tag) throw new Error(`not a tag at: ${rest.slice(0, 60)}`);
    const [whole, closing, name, attributeText, selfClosing] = tag;
    rest = rest.slice(whole.length);
    if (closing) {
      if (attributeText || selfClosing || open.pop() !== name) throw new Error(`unexpected </${name}>`);
      continue;
    }
    const attributes: Record<string, string> = {};
    for (const [, key, value] of attributeText!.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      if (key! in attributes) throw new Error(`<${name}> repeats ${key}`);
      attributes[key!] = value!;
    }
    elements.push({ name: name!, attributes });
    if (!selfClosing) open.push(name!);
  }
  if (open.length) throw new Error(`unclosed <${open.join("> <")}>`);
  return elements;
}

const idsOf = (drawing: FluffyDrawing) => elementsOf(fluffyMarkup(drawing)).flatMap((element) => element.attributes.id ?? []);

describe("Fluffy's looks", () => {
  it("has a look for every body id a bot can store", () => {
    for (const id of MASCOT_BODY_IDS) expect(fluffyLook(id)).toBe(FLUFFY_LOOKS[id]);
    expect(Object.keys(FLUFFY_LOOKS).sort()).toEqual([...MASCOT_BODY_IDS].sort());
  });

  it("gives each look its own name and its own drawing", () => {
    const looks = Object.values(FLUFFY_LOOKS);
    expect(new Set(looks.map((look) => look.name)).size).toBe(looks.length);
    expect(new Set(looks.map((look) => `${look.ears} ${look.marking}`)).size).toBe(looks.length);
  });

  it("is Fluffy itself for a body it does not know", () => {
    for (const unknown of ["pumpkin", "", null, undefined]) expect(fluffyLook(unknown)).toBe(FLUFFY_LOOKS.cursor);
  });

  it("mirrors the right ear from the left, and mixes the two for a half-flopped look", () => {
    const [left, right] = fluffyParts(FLUFFY_LOOKS.hexagon).ears;
    expect(right.root).toEqual([100 - left.root[0], left.root[1]]);
    const half = fluffyParts(FLUFFY_LOOKS.star).ears;
    expect(half[0]).toEqual(left);
    expect(half[1]).toEqual(fluffyParts(FLUFFY_LOOKS.cursor).ears[1]);
  });
});

describe("Fluffy's coat and colours", () => {
  it("wears the night coat only for a black face colour", () => {
    expect(fluffyCoat("black")).toBe("night");
    for (const other of ["white", "", null, undefined]) expect(fluffyCoat(other)).toBe("snow");
  });

  it("resolves every tone of every colour and coat to a six-digit hex", () => {
    for (const color of [...Object.keys(FLUFFY_COLORS), "no-such-colour", null]) {
      for (const coat of ["snow", "night"] as const) {
        for (const [name, tone] of Object.entries(fluffyTones(color, coat))) {
          for (const value of [tone].flat()) expect(value, `${color} ${coat} ${name}`).toMatch(HEX);
        }
      }
    }
  });

  it("uses the brand colour for a colour it does not know", () => {
    expect(fluffyTones("no-such-colour")).toEqual(fluffyTones("chrome"));
    expect(fluffyTones(null).accent).toBe(FLUFFY_COLORS.chrome);
  });
});

describe("fluffyMarkup", () => {
  it.each(LAYOUTS)("writes well-formed markup for the %s layout, in every look and mood", (layout) => {
    for (const look of Object.values(FLUFFY_LOOKS)) {
      for (const mood of Object.keys(FLUFFY_POSES) as Array<keyof typeof FLUFFY_POSES>) {
        for (const coat of ["snow", "night"] as const) {
          const [svg, ...inside] = elementsOf(fluffySvg({ look, mood, coat, layout, color: "teal" }));
          expect(svg).toEqual({ name: "svg", attributes: { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 100 100" } });
          expect(inside.length).toBeGreaterThan(10);
        }
      }
    }
  });

  it.each(LAYOUTS)("defines every gradient the %s layout paints with, each once", (layout) => {
    const elements = elementsOf(fluffyMarkup({ layout }));
    const ids = elements.flatMap((element) => element.attributes.id ?? []);
    expect(new Set(ids).size).toBe(ids.length);
    const painted = elements.flatMap((element) => [element.attributes.fill, element.attributes.stroke])
      .flatMap((paint) => /^url\(#(.+)\)$/.exec(paint ?? "")?.[1] ?? []);
    expect(painted.length).toBeGreaterThan(0);
    for (const id of painted) expect(ids).toContain(id);
  });

  it("keeps two drawings' gradients apart by their id prefix", () => {
    const first = idsOf({ id: "a" });
    const second = idsOf({ id: "b" });
    expect(first.length).toBeGreaterThan(0);
    for (const id of first) expect(id.startsWith("a-")).toBe(true);
    expect(first.filter((id) => second.includes(id))).toEqual([]);
    expect(fluffyMarkup({ id: "a" })).not.toContain("url(#b-");
  });

  it("draws the tile only for the tile layout and the body only for the figure", () => {
    const names = (layout: (typeof LAYOUTS)[number]) => elementsOf(fluffyMarkup({ layout })).map((element) => element.name);
    expect(names("tile")).toContain("circle");
    expect(names("face")).not.toContain("circle");
    expect(names("figure")).not.toContain("circle");
    expect(names("figure").length).toBeGreaterThan(names("face").length);
    expect(elementsOf(fluffyMarkup({ layout: "tile", radius: 0 })).find((element) => element.name === "rect")?.attributes.rx).toBe("0");
  });
});
