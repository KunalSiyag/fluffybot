import { currentClientStateKey } from "./client-state-keys.ts";

// Exact app-owned browser state that belongs in an encrypted full backup.
// Never include cookies, authentication tokens, connection caches or unknown keys.
export const WORKSPACE_BACKUP_CLIENT_KEYS = [
  "fluffybot-drafts",
  "fluffybot-draft-attachments",
  "fluffybot-draft-send-ids",
  "fluffybot-draft-channel-modes",
  "fluffybot-skin",
  "fluffybot-show-threads",
  "fluffybot-show-run-card",
  "fluffybot-send-key",
  "fluffybot-color-user-bubbles",
  "fluffybot-chat-width",
  "fluffybot.sidebarDensity",
  "fluffybot.sidebarToolsLayout",
  "fluffybot.sidebarCollapsedSections.v1",
  "fluffybot.sidebarSectionOrder.v1",
  "fluffybot-analytics-opt-out",
  "fluffybot.remote-voice.v1",
] as const;

export type WorkspaceBackupClientState = Partial<Record<(typeof WORKSPACE_BACKUP_CLIENT_KEYS)[number], string>>;

/** Browser state from a backup, with every key an earlier version saved under its current name; other keys are kept as they are. */
export function currentClientState<T>(state: Record<string, T>): Record<string, T> {
  const current = new Map<string, T>();
  for (const [key, value] of Object.entries(state)) {
    const name = currentClientStateKey(key) ?? key;
    if (!current.has(name) || name === key) current.set(name, value);
  }
  return Object.fromEntries(current);
}
