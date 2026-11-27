/** The internal routes that put a saved login, a secret or a vault item to use, or ask the person for one. */
export const VAULT_ROUTES: ReadonlySet<string> = new Set([
  "/api/internal/fill-login",
  "/api/internal/request-credential",
  "/api/internal/request-sign-in",
  "/api/internal/mcp-servers",
]);

export const OUTSIDE_VAULT_REFUSAL =
  "Saved logins, secrets and vault items are locked while you handle outside work such as an email or a webhook. Say in this chat what you need; the person can do it, or ask you from their own message.";

/**
 * Security: a turn an email or webhook started runs on text anyone can send, so it may not use or ask for a secret.
 * The person's own message in that chat starts a turn of theirs, which may.
 */
export function outsideVaultRefusal(input: { method: string; path: string; startedOutside: boolean }): string | null {
  if (!input.startedOutside || !VAULT_ROUTES.has(input.path)) return null;
  if (input.path === "/api/internal/mcp-servers" && input.method === "GET") return null;
  return OUTSIDE_VAULT_REFUSAL;
}
