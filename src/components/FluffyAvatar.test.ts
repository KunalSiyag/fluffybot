import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MascotAvatar } from "./Avatar";
import { FLUFFY_FIGURE_FROM, FluffyAvatar, type FluffyAvatarProps } from "./FluffyAvatar";
import { FLUFFY_LOOKS, FLUFFY_TILE_RADIUS, fluffyParts, fluffyTones, type FluffyLook, type FluffyShape } from "../../shared/fluffy";

const render = (props: FluffyAvatarProps = {}) =>
  renderToStaticMarkup(createElement(FluffyAvatar, { color: "blue", animated: false, ...props }));

const outlines = (markup: string) => [...markup.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]);
const drawn = (shapes: readonly FluffyShape[]) => shapes.flatMap((shape) => ("path" in shape ? [shape.path] : []));
const gradientIds = (markup: string) => [...markup.matchAll(/<(?:radial|linear)Gradient id="([^"]+)"/g)].map((match) => match[1]);

describe("FluffyAvatar", () => {
  it("is a face on a coloured tile below 72px", () => {
    const markup = render({ size: FLUFFY_FIGURE_FROM - 1 });
    const [from, to] = fluffyTones("blue").tile;
    expect(markup).toContain('data-layout="tile"');
    expect(markup).toContain(`rx="${FLUFFY_TILE_RADIUS}"`);
    expect(markup).toContain(`stop-color="${from}"`);
    expect(markup).toContain(`stop-color="${to}"`);
    expect(gradientIds(markup).filter((id) => id.endsWith("-bodyFur"))).toEqual([]);
    expect(outlines(markup)).not.toContain(drawn(fluffyParts(FLUFFY_LOOKS.cursor).tail)[0]);
  });

  it("is the whole sitting puppy from 72px up", () => {
    const markup = render({ size: FLUFFY_FIGURE_FROM });
    const parts = fluffyParts(FLUFFY_LOOKS.cursor);
    expect(markup).toContain('data-layout="figure"');
    expect(gradientIds(markup).filter((id) => id.endsWith("-tile"))).toEqual([]);
    expect(markup).not.toContain("<clipPath");
    expect(outlines(markup)).toEqual([
      ...drawn(parts.tail),
      ...drawn(parts.body),
      ...drawn(parts.collar),
      ...parts.ears.flatMap((ear) => drawn(ear.shapes)),
      ...drawn(parts.head),
      ...drawn(parts.eyes.open),
      ...drawn(parts.mouth.smile),
    ]);
  });

  it("draws the ears and marking of the look it is given", () => {
    const face = (look: FluffyLook) => {
      const parts = fluffyParts(look);
      return [...parts.ears.flatMap((ear) => drawn(ear.shapes)), ...drawn(parts.head), ...drawn(parts.eyes.open), ...drawn(parts.mouth.smile)];
    };
    const scout = outlines(render({ look: FLUFFY_LOOKS.hexagon }));
    expect(scout).toEqual(face(FLUFFY_LOOKS.hexagon));
    expect(scout).not.toEqual(face(FLUFFY_LOOKS.cursor));
    const perkyEar = drawn(fluffyParts({ ears: "perky", marking: "none" }).ears[0].shapes);
    expect(perkyEar).toHaveLength(3);
    for (const outline of perkyEar) expect(scout).toContain(outline);
    expect(outlines(render({ look: FLUFFY_LOOKS.diamond })).length).toBe(scout.length + 1);
  });

  it("wears the night coat for a black face colour", () => {
    const night = fluffyTones("blue", "night").furStops;
    const snow = fluffyTones("blue", "snow").furStops;
    const worn = (faceColor: "black" | "white" | null) =>
      renderToStaticMarkup(createElement(MascotAvatar, { color: "blue", faceColor, animated: false }));
    for (const stop of night) expect(worn("black")).toContain(`stop-color="${stop}"`);
    for (const faceColor of ["white", null] as const) {
      for (const stop of snow) expect(worn(faceColor)).toContain(`stop-color="${stop}"`);
      expect(worn(faceColor)).not.toContain(`stop-color="${night[0]}"`);
    }
    expect(render({ coat: "night" })).toContain(`fill="${fluffyTones("blue", "night").ink}"`);
  });

  it("holds still when it is not animated, and when it is too small to show motion", () => {
    expect(render({ animated: false })).not.toContain("data-live");
    expect(render({ animated: true, size: 44 })).toContain('data-live=""');
    expect(render({ animated: true, size: 16 })).not.toContain("data-live");
  });

  it("draws a mood's marks and the alert badge only while it moves", () => {
    expect(render({ mood: "thinking", animated: true })).toContain("fluffy-dots");
    expect(render({ mood: "thinking", animated: false })).not.toContain("fluffy-dots");
    expect(render({ mood: "alert", animated: true })).toContain("fluffy-badge");
    expect(render({ mood: "alert", animated: false })).not.toContain("fluffy-badge");
  });

  it("is a named image with a label, and hidden from assistive technology without one", () => {
    const named = render({ label: "Scout" });
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="Scout"');
    expect(named).not.toContain("aria-hidden");
    for (const label of ["", null, undefined]) {
      const hidden = render({ label });
      expect(hidden).toContain('aria-hidden="true"');
      expect(hidden).not.toContain("role=");
      expect(hidden).not.toContain("aria-label");
    }
  });

  it("keeps two puppies on one page from sharing gradients", () => {
    const markup = renderToStaticMarkup(
      createElement("div", null, createElement(FluffyAvatar, { color: "blue" }), createElement(FluffyAvatar, { color: "red" })),
    );
    const ids = gradientIds(markup);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, id] of markup.matchAll(/url\(#([^)]+)\)/g)) expect(markup).toContain(`id="${id}"`);
  });
});
