import { describe, expect, it } from "vitest";

import { currentFormatId, withCurrentFormat } from "./format-id.ts";
import { currentClientState, WORKSPACE_BACKUP_CLIENT_KEYS } from "./workspace-backup-client.ts";

describe("format ids written under an earlier name", () => {
  it("read as the current id, and nothing else changes", () => {
    expect(currentFormatId("openmaus.package")).toBe("fluffybot.package");
    expect(currentFormatId("openmaus.grok/1")).toBe("fluffybot.grok/1");
    expect(currentFormatId("fluffybot.backup")).toBe("fluffybot.backup");
    expect(currentFormatId("grokbot-bundle/v1")).toBe("grokbot-bundle/v1");
    expect(currentFormatId(7)).toBe(7);
    const current = { format: "fluffybot.team", version: 2 };
    expect(withCurrentFormat(current)).toBe(current);
    expect(withCurrentFormat({ format: "openmaus.team", version: 2 })).toEqual(current);
    for (const value of [null, "text", [1], { version: 2 }]) expect(withCurrentFormat(value)).toBe(value);
  });
});

describe("browser state a backup kept under earlier key names", () => {
  it("is given each key's current name, and a current key wins over its earlier spelling", () => {
    expect(currentClientState({ "omb-drafts": "old", "openmausbot.sidebarDensity": "compact", "fluffybot-send-key": "enter" })).toEqual({
      "fluffybot-drafts": "old", "fluffybot.sidebarDensity": "compact", "fluffybot-send-key": "enter",
    });
    expect(currentClientState({ "fluffybot-drafts": "new", "omb-drafts": "old" })).toEqual({ "fluffybot-drafts": "new" });
    expect(currentClientState({ "omb-drafts": "old", "fluffybot-drafts": "new" })).toEqual({ "fluffybot-drafts": "new" });
    expect(Object.keys(currentClientState({ "omb-drafts": "", "omb-analytics-opt-out": "1", "openmausbot.remote-voice.v1": "on" }))
      .every((key) => (WORKSPACE_BACKUP_CLIENT_KEYS as readonly string[]).includes(key))).toBe(true);
  });
});
