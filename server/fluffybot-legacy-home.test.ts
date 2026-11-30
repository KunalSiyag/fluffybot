import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { adoptLegacyHome, adoptLegacyLayout } from "./fluffybot-legacy-home.ts";

const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "fluffybot-legacy-home-"));
  homes.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("a box's home from a release named Dotbox", () => {
  it("moves the data folder and the launcher's state folder to their current names, leaving links at the old ones", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const root = home({ ".openmausbot/dotbox/gmi-key": "key\n", ".openmausbot/store.json": "kept" });
    const dataDir = join(root, ".fluffybot");
    expect(adoptLegacyHome(root, dataDir, join(dataDir, "fluffybot"))).toEqual([
      `${join(root, ".openmausbot")} -> ${dataDir}`,
      `${join(dataDir, "dotbox")} -> ${join(dataDir, "fluffybot")}`,
    ]);
    expect(readFileSync(join(dataDir, "store.json"), "utf8")).toBe("kept");
    expect(readFileSync(join(dataDir, "fluffybot", "gmi-key"), "utf8")).toBe("key\n");
    expect(readlinkSync(join(root, ".openmausbot"))).toBe(process.platform === "win32" ? dataDir : ".fluffybot");
    expect(readlinkSync(join(dataDir, "dotbox"))).toBe(process.platform === "win32" ? join(dataDir, "fluffybot") : "fluffybot");
    expect(readFileSync(join(root, ".openmausbot", "dotbox", "gmi-key"), "utf8")).toBe("key\n");
    expect(adoptLegacyHome(root, dataDir, join(dataDir, "fluffybot"))).toEqual([]);
  });

  it("leaves a home that already has the current names alone, and moves only the state folder of a named data folder", () => {
    const current = home({ ".fluffybot/fluffybot/gmi-key": "new", ".openmausbot/dotbox/gmi-key": "old" });
    expect(adoptLegacyHome(current, join(current, ".fluffybot"), join(current, ".fluffybot", "fluffybot"))).toEqual([]);
    expect(readFileSync(join(current, ".openmausbot", "dotbox", "gmi-key"), "utf8")).toBe("old");

    const named = home({ "data/dotbox/gmi-key": "old", ".openmausbot/store.json": "another install's" });
    const dataDir = join(named, "data");
    expect(adoptLegacyHome(named, dataDir, join(dataDir, "fluffybot"))).toEqual([`${join(dataDir, "dotbox")} -> ${join(dataDir, "fluffybot")}`]);
    expect(readFileSync(join(dataDir, "fluffybot", "gmi-key"), "utf8")).toBe("old");
    expect(existsSync(join(named, ".fluffybot"))).toBe(false);
  });
});

describe("a home from a release named Dotbox that arrives to replace this one", () => {
  it("leaves links at the old names that point where the folders land, even as absolute links (Windows junctions)", () => {
    const root = home({ ".fluffybot/fluffybot/gmi-key": "replaced", "incoming/.openmausbot/dotbox/gmi-key": "arrived" });
    const staging = join(root, "incoming");
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      adoptLegacyLayout(staging, root, join(root, ".fluffybot", "fluffybot"));
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
    }
    for (const entry of readdirSync(staging)) {
      rmSync(join(root, entry), { recursive: true, force: true });
      renameSync(join(staging, entry), join(root, entry));
    }
    rmSync(staging, { recursive: true });
    expect(readlinkSync(join(root, ".openmausbot"))).toBe(join(root, ".fluffybot"));
    expect(readlinkSync(join(root, ".fluffybot", "dotbox"))).toBe(join(root, ".fluffybot", "fluffybot"));
    expect(readFileSync(join(root, ".openmausbot", "dotbox", "gmi-key"), "utf8")).toBe("arrived");
  });
});
