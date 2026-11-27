// FluffyBot on GMI: the GMI API key is both the locator (GMI always knows where the account's FluffyBot is served, which
// changes on every redeploy) and the credential (the server redeems it for a pairing code).
import { ensureFluffyBot, GMI_KEY_PATTERN } from "./gmi-fluffybot.generated.mjs";

export { GMI_KEY_PATTERN };

/**
 * A one-time pairing link at the account's FluffyBot, ready for the app's existing connect flow. `create` lets a
 * sign-in the person started set a FluffyBot up when the account has none; a silent reconnect never passes it.
 */
export async function gmiPairingLink(key, deps = {}) {
  const fetcher = deps.fetcher ?? globalThis.fetch;
  const { origin } = await ensureFluffyBot(key, {
    fetcher,
    create: deps.create === true,
    ...(deps.apiBase ? { apiBase: deps.apiBase } : {}),
    ...(deps.onStep ? { onStep: deps.onStep } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.startTimeoutMs ? { startTimeoutMs: deps.startTimeoutMs } : {}),
  });
  let response;
  try {
    response = await fetcher(`${origin}/api/auth/gmi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: key.trim() }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 8_000),
    });
  } catch {
    throw new Error("the FluffyBot server could not be reached; try again in a moment");
  }
  if (!response.ok) {
    let message = `sign-in failed (${response.status})`;
    try { message = (await response.json())?.error ?? message; } catch {}
    throw new Error(message);
  }
  const body = await response.json().catch(() => null);
  if (typeof body?.code !== "string" || !body.code) throw new Error("the FluffyBot server did not issue a sign-in code");
  return `${origin}/pair#code=${encodeURIComponent(body.code)}`;
}
