import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { adoptLegacySentinelState, defaultSentinelOut, isInside } from "./paths.ts";

describe("sentinel paths", () => {
  it("keeps Sentinel's files in the platform's state folder, outside the data dir", () => {
    expect(defaultSentinelOut("/Users/maus/.fluffybot", "darwin", "/Users/maus", {})).toBe("/Users/maus/Library/Application Support/fluffybot-sentinel");
    expect(defaultSentinelOut("/home/maus/.fluffybot", "linux", "/home/maus", {})).toBe("/home/maus/.local/state/fluffybot-sentinel");
    expect(defaultSentinelOut("/home/maus/.fluffybot", "linux", "/home/maus", { XDG_STATE_HOME: "/var/state/maus" })).toBe("/var/state/maus/fluffybot-sentinel");
    // a relative XDG_STATE_HOME is invalid by the spec and ignored
    expect(defaultSentinelOut("/home/maus/.fluffybot", "linux", "/home/maus", { XDG_STATE_HOME: "state" })).toBe("/home/maus/.local/state/fluffybot-sentinel");
    expect(defaultSentinelOut("C:\\Users\\maus\\.fluffybot", "win32", "C:\\Users\\maus", { LOCALAPPDATA: "D:\\Local" })).toBe("D:\\Local\\fluffybot-sentinel");
  });

  it("gives any other data dir its own subfolder, the same one every time", () => {
    const other = defaultSentinelOut("/srv/fluffybot-data", "linux", "/home/maus", {});
    expect(other).toMatch(/^\/home\/maus\/\.local\/state\/fluffybot-sentinel\/data-[0-9a-f]{12}$/);
    expect(defaultSentinelOut("/srv/fluffybot-data", "linux", "/home/maus", {})).toBe(other);
    expect(defaultSentinelOut("/srv/fluffybot-data-2", "linux", "/home/maus", {})).not.toBe(other);
  });

  it("knows when a folder is inside another", () => {
    expect(isInside("/d/fluffybot/sentinel", "/d/fluffybot", "linux")).toBe(true);
    expect(isInside("/d/fluffybot", "/d/fluffybot", "linux")).toBe(true);
    expect(isInside("/d/fluffybot-sentinel", "/d/fluffybot", "linux")).toBe(false);
    expect(isInside("/d", "/d/fluffybot", "linux")).toBe(false);
    expect(isInside("C:\\d\\fluffybot\\x", "C:\\d\\fluffybot", "win32")).toBe(true);
  });

  it("takes over the folder an earlier version kept Sentinel's files in", () => {
    const state = mkdtempSync(join(tmpdir(), "fluffybot-sentinel-state-"));
    try {
      mkdirSync(join(state, "openmausbot-sentinel"));
      writeFileSync(join(state, "openmausbot-sentinel", "issues.jsonl"), "{}\n");
      adoptLegacySentinelState(join(state, "fluffybot-sentinel", "data-0123456789ab"));
      expect(readFileSync(join(state, "fluffybot-sentinel", "issues.jsonl"), "utf8")).toBe("{}\n");
      expect(existsSync(join(state, "openmausbot-sentinel"))).toBe(false);
      mkdirSync(join(state, "openmausbot-sentinel"));
      adoptLegacySentinelState(join(state, "fluffybot-sentinel"));
      expect(existsSync(join(state, "openmausbot-sentinel"))).toBe(true);
    } finally { rmSync(state, { recursive: true, force: true }); }
  });
});
