import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { adoptLegacyDesktopBridge } from "./earlier-versions";

describe("a page inside an older desktop app", () => {
  it("uses window.ogb as window.fluffybot when that is all the older app's preload gives it", () => {
    const ogb = { platform: "linux" };
    const page: Record<string, unknown> = { ogb };
    adoptLegacyDesktopBridge(page);
    expect(page.fluffybot).toBe(ogb);
  });

  it("leaves the current bridge alone, and a browser without one", () => {
    const fluffybot = { platform: "darwin" };
    const page: Record<string, unknown> = { fluffybot, ogb: { platform: "linux" } };
    adoptLegacyDesktopBridge(page);
    expect(page.fluffybot).toBe(fluffybot);
    const browser: Record<string, unknown> = {};
    adoptLegacyDesktopBridge(browser);
    expect(browser.fluffybot).toBeUndefined();
  });

  it.each(["src/main.tsx", "src/rail.tsx"])("%s takes the old bridge and storage keys before any other module runs", (entry) => {
    const firstImport = readFileSync(entry, "utf8").split(/\r?\n/).find((line) => line.startsWith("import "));
    expect(firstImport).toBe('import "./lib/earlier-versions";');
  });
});
