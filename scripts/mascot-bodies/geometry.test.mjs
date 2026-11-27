import { describe, expect, it } from "vitest";

import { flatten } from "./geometry.ts";

/** A 100x100 box at the origin, as four degenerate cubics. */
const BOX =
  "M0 0 C33.33 0 66.67 0 100 0 C100 33.33 100 66.67 100 100 " +
  "C66.67 100 33.33 100 0 100 C0 66.67 0 33.33 0 0 Z";

describe("flatten", () => {
  it("walks a closed path into one polyline", () => {
    const polylines = flatten(BOX);
    expect(polylines).toHaveLength(1);
    expect(polylines[0].length).toBeGreaterThan(4);
  });

  it("keeps every sampled point on the box it came from", () => {
    for (const [x, y] of flatten(BOX)[0]) {
      const onEdge =
        Math.abs(x) < 0.01 || Math.abs(x - 100) < 0.01 ||
        Math.abs(y) < 0.01 || Math.abs(y - 100) < 0.01;
      expect(onEdge, `(${x}, ${y}) left the box`).toBe(true);
    }
  });
});
