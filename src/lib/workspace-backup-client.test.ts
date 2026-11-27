import { describe, expect, it } from "vitest";
import { applyWorkspaceClientState, collectWorkspaceClientState } from "./workspace-backup-client";
import { SEND_KEY_KEY } from "./send-key";

function memory(values: Record<string, string>) {
  const entries = new Map(Object.entries(values));
  return { entries, getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } };
}

describe("full-backup browser state", () => {
  it("exports exact app drafts/preferences, never saved webhook credentials or auth/cache keys", () => {
    const storage = memory({ "fluffybot-drafts": "draft", "fluffybot-webhook-credentials": "private URL", "fluffybot-skin": "daylight", "auth-token": "secret", "fluffybot-connected-apps": "cached accounts", "fluffybot-email-gate": "identity", "fluffybot-pending-workspace-restore": "old" });
    expect(collectWorkspaceClientState(storage)).toEqual({ "fluffybot-drafts": "draft", "fluffybot-skin": "daylight" });
  });

  it("replaces only allowlisted keys and clears old drafts absent from the backup", () => {
    const storage = memory({ "fluffybot-drafts": "old", "fluffybot-draft-attachments": "old attachment", "auth-token": "keep", "fluffybot-webhook-credentials": "destination URL" });
    applyWorkspaceClientState({ "fluffybot-drafts": "restored", "fluffybot-show-threads": "false" }, storage);
    expect(Object.fromEntries(storage.entries)).toEqual({ "fluffybot-drafts": "restored", "fluffybot-show-threads": "false", "auth-token": "keep", "fluffybot-webhook-credentials": "destination URL" });
  });

  it("restores a backup made before the rename, its keys under their current names", () => {
    const storage = memory({ "fluffybot-drafts": "now", "auth-token": "keep" });
    applyWorkspaceClientState({ "omb-drafts": "then", "openmausbot.sidebarDensity": "compact", "omb-chat-width": "wide" }, storage);
    expect(Object.fromEntries(storage.entries)).toEqual({ "fluffybot-drafts": "then", "fluffybot.sidebarDensity": "compact", "fluffybot-chat-width": "wide", "auth-token": "keep" });
  });

  it("carries the run card visibility choice in a workspace backup", () => {
    const storage = memory({ "fluffybot-show-run-card": "0" });
    expect(collectWorkspaceClientState(storage)).toEqual({ "fluffybot-show-run-card": "0" });
    applyWorkspaceClientState({ "fluffybot-show-run-card": "1" }, storage);
    expect(storage.getItem("fluffybot-show-run-card")).toBe("1");
  });

  it("carries the send key choice in a workspace backup", () => {
    const storage = memory({ [SEND_KEY_KEY]: "mod-enter" });
    expect(collectWorkspaceClientState(storage)).toEqual({ "fluffybot-send-key": "mod-enter" });
    applyWorkspaceClientState({ "fluffybot-send-key": "enter" }, storage);
    expect(storage.getItem(SEND_KEY_KEY)).toBe("enter");
  });

  it("carries the message color choice and leaves older backups opted out", () => {
    const storage = memory({ "fluffybot-color-user-bubbles": "1" });
    expect(collectWorkspaceClientState(storage)).toEqual({ "fluffybot-color-user-bubbles": "1" });
    applyWorkspaceClientState({ "fluffybot-color-user-bubbles": "0" }, storage);
    expect(storage.getItem("fluffybot-color-user-bubbles")).toBe("0");
    applyWorkspaceClientState({}, storage);
    expect(storage.getItem("fluffybot-color-user-bubbles")).toBeNull();
  });

  it("carries the chat width choice and clears it for older backups", () => {
    const storage = memory({ "fluffybot-chat-width": "full" });
    expect(collectWorkspaceClientState(storage)).toEqual({ "fluffybot-chat-width": "full" });
    applyWorkspaceClientState({ "fluffybot-chat-width": "wide" }, storage);
    expect(storage.getItem("fluffybot-chat-width")).toBe("wide");
    applyWorkspaceClientState({}, storage);
    expect(storage.getItem("fluffybot-chat-width")).toBeNull();
  });

  it.each([null, [], { "auth-token": "injected" }, { "fluffybot-webhook-credentials": "source URL" }, { "fluffybot-drafts": 1 }])("rejects invalid client state before clearing anything (%j)", (value) => {
    const storage = memory({ "fluffybot-drafts": "old", "auth-token": "keep" });
    expect(() => applyWorkspaceClientState(value, storage)).toThrow("Invalid backup browser state");
    expect(Object.fromEntries(storage.entries)).toEqual({ "fluffybot-drafts": "old", "auth-token": "keep" });
  });

  it("rolls browser state back if restored values exceed storage quota", () => {
    const storage = memory({ "fluffybot-drafts": "old", "fluffybot-skin": "daylight", "auth-token": "keep" });
    const original = storage.setItem;
    storage.setItem = (key, value) => { if (value === "too large") throw new Error("quota"); original(key, value); };
    expect(() => applyWorkspaceClientState({ "fluffybot-drafts": "too large" }, storage)).toThrow("quota");
    expect(Object.fromEntries(storage.entries)).toEqual({ "fluffybot-drafts": "old", "fluffybot-skin": "daylight", "auth-token": "keep" });
  });
});
