import { describe, expect, it } from "vitest";

import { adoptLegacyClientState, currentClientStateKey, LEGACY_CLIENT_STATE_COPIED } from "./client-state-keys.ts";
import { currentClientState, WORKSPACE_BACKUP_CLIENT_KEYS } from "./workspace-backup-client.ts";

function memory(values: Record<string, string>, { full = new Set<string>() } = {}) {
  const entries = new Map(Object.entries(values));
  return {
    entries,
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full.has(key)) throw new DOMException("full", "QuotaExceededError");
      entries.set(key, value);
    },
  };
}

describe("browser-storage keys from before the rename", () => {
  it("maps every earlier spelling to the current one, and nothing else", () => {
    expect(currentClientStateKey("omb-drafts")).toBe("fluffybot-drafts");
    expect(currentClientStateKey("omb.cloudWelcome.done")).toBe("fluffybot.cloudWelcome.done");
    expect(currentClientStateKey("omb:chatgpt-plan-welcome:abc")).toBe("fluffybot:chatgpt-plan-welcome:abc");
    expect(currentClientStateKey("openmausbot.sidebarDensity")).toBe("fluffybot.sidebarDensity");
    expect(currentClientStateKey("dotbox.cloud")).toBe("fluffybot.cloud");
    expect(currentClientStateKey("dotbox-advanced-mode")).toBe("fluffybot-advanced-mode");
    for (const key of ["fluffybot-drafts", "auth-token", "ombudsman", "theme"]) expect(currentClientStateKey(key)).toBeNull();
  });

  it("copies each old key to its current name once, keeps the old one, and never overwrites a current value", () => {
    const storage = memory({
      "omb-drafts": "{\"t1\":\"half a sentence\"}",
      "omb-skin": "daylight",
      "fluffybot-skin": "night",
      "openmausbot.sidebarDensity": "compact",
      "omb-team-canvas:env-1": "{\"x\":1}",
      "omb.team-private-chats.team-9": "seen",
      "auth-token": "keep",
    });
    expect(adoptLegacyClientState(storage).sort()).toEqual([
      "fluffybot-drafts", "fluffybot-team-canvas:env-1", "fluffybot.sidebarDensity", "fluffybot.team-private-chats.team-9",
    ]);
    expect(storage.getItem("fluffybot-drafts")).toBe("{\"t1\":\"half a sentence\"}");
    expect(storage.getItem("fluffybot-skin")).toBe("night");
    expect(storage.getItem("omb-drafts")).toBe("{\"t1\":\"half a sentence\"}");
    expect(storage.getItem(LEGACY_CLIENT_STATE_COPIED)).toBe("1");
  });

  it("does it only once: a key the app removed later is not brought back from its old copy", () => {
    const storage = memory({ "omb-drafts": "old draft" });
    adoptLegacyClientState(storage);
    storage.entries.delete("fluffybot-drafts");
    expect(adoptLegacyClientState(storage)).toEqual([]);
    expect(storage.getItem("fluffybot-drafts")).toBeNull();
  });

  it("of two old keys that now share a name, keeps the newer version's", () => {
    const storage = memory({ "openmausbot.cloud": "upstream", "dotbox.cloud": "dotbox", "omb.cloud": "omb" });
    adoptLegacyClientState(storage);
    expect(storage.getItem("fluffybot.cloud")).toBe("dotbox");
  });

  it("tries again next start when storage was full", () => {
    const storage = memory({ "omb-drafts": "draft" }, { full: new Set(["fluffybot-drafts"]) });
    expect(adoptLegacyClientState(storage)).toEqual([]);
    expect(storage.getItem(LEGACY_CLIENT_STATE_COPIED)).toBeNull();
  });

  it("a backup made before keeps its browser state: old keys read under the current names, the current key winning", () => {
    expect(currentClientState({ "omb-drafts": "old", "openmausbot.sidebarDensity": "compact", "fluffybot-skin": "night", "omb-skin": "daylight" }))
      .toEqual({ "fluffybot-drafts": "old", "fluffybot.sidebarDensity": "compact", "fluffybot-skin": "night" });
    const legacyKeys = WORKSPACE_BACKUP_CLIENT_KEYS.map((key) => key.replace(/^fluffybot-/, "omb-").replace(/^fluffybot\./, "openmausbot."));
    expect(Object.keys(currentClientState(Object.fromEntries(legacyKeys.map((key) => [key, "x"]))))).toEqual([...WORKSPACE_BACKUP_CLIENT_KEYS]);
  });
});
