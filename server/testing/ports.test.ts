import { expect, it } from "vitest";

import { laneShare } from "./ports.ts";

it("gives each side-by-side lane its own part of the range, with room for the block's widest offset", () => {
  expect(laneShare(19_600, 3_000, 1, undefined)).toEqual({ from: 19_600, span: 3_000 });
  const shares = [0, 1, 2, 3].map((index) => laneShare(19_600, 3_000, 1, `${index}/4`));
  expect(shares).toEqual([
    { from: 19_600, span: 749 }, { from: 20_350, span: 749 }, { from: 21_100, span: 749 }, { from: 21_850, span: 749 },
  ]);
  for (const [index, share] of shares.entries()) {
    const highest = share.from + share.span - 1 + 1;
    if (index + 1 < shares.length) expect(highest).toBeLessThan(shares[index + 1]!.from);
  }
  expect(laneShare(19_600, 3_000, 1, "4/4")).toEqual({ from: 19_600, span: 3_000 });
  expect(laneShare(19_600, 3_000, 1, "nonsense")).toEqual({ from: 19_600, span: 3_000 });
});
