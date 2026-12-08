import { PLAIN_NAMES, storageKey, type KeyStore } from "./stored-keys";

/**
 * Why this phone was signed out. `signed-out` is the person's own Sign out; every other reason is forced:
 * `session-ended` when the server said 401 for the session, `no-fluffybot` when GMI kept listing no running FluffyBot,
 * `key-refused` when GMI or the FluffyBot kept refusing the saved key.
 */
export type SignOutReason = "signed-out" | "session-ended" | "no-fluffybot" | "key-refused";

export interface SignOutLog {
  /** When this phone started keeping the log, in ms since the epoch. */
  since: number;
  counts: Partial<Record<SignOutReason, number>>;
  /** The latest sign-outs, oldest first, at most `RECENT_SIGN_OUTS`. */
  recent: Array<{ at: number; reason: SignOutReason }>;
}

export const RECENT_SIGN_OUTS = 20;
const REASONS: readonly SignOutReason[] = ["signed-out", "session-ended", "no-fluffybot", "key-refused"];
const WEEK_MS = 7 * 24 * 60 * 60_000;
const LOG_KEY = storageKey(PLAIN_NAMES.signOuts);

const isReason = (value: unknown): value is SignOutReason => REASONS.includes(value as SignOutReason);

function parseLog(value: string | null): SignOutLog | null {
  if (!value) return null;
  try {
    const raw = JSON.parse(value) as Partial<SignOutLog>;
    if (typeof raw.since !== "number") return null;
    const counts: SignOutLog["counts"] = {};
    for (const reason of REASONS) {
      const count = raw.counts?.[reason];
      if (typeof count === "number" && count > 0) counts[reason] = count;
    }
    const recent = Array.isArray(raw.recent)
      ? raw.recent.filter((entry) => typeof entry?.at === "number" && isReason(entry.reason)).slice(-RECENT_SIGN_OUTS)
      : [];
    return { since: raw.since, counts, recent };
  } catch {
    return null;
  }
}

export async function readSignOuts(store: KeyStore, now = Date.now()): Promise<SignOutLog> {
  return parseLog(await store.get(LOG_KEY)) ?? { since: now, counts: {}, recent: [] };
}

export async function recordSignOut(store: KeyStore, reason: SignOutReason, now = Date.now()): Promise<SignOutLog> {
  const log = await readSignOuts(store, now);
  const next: SignOutLog = {
    since: log.since,
    counts: { ...log.counts, [reason]: (log.counts[reason] ?? 0) + 1 },
    recent: [...log.recent, { at: now, reason }].slice(-RECENT_SIGN_OUTS),
  };
  await store.set(LOG_KEY, JSON.stringify(next));
  return next;
}

export function forcedSignOuts(log: SignOutLog): number {
  return REASONS.filter((reason) => reason !== "signed-out").reduce((sum, reason) => sum + (log.counts[reason] ?? 0), 0);
}

/** Forced sign-outs per week since the log began, counting a log younger than a week as one week. */
export function forcedSignOutsPerWeek(log: SignOutLog, now = Date.now()): number {
  return forcedSignOuts(log) / Math.max(1, (now - log.since) / WEEK_MS);
}

const REASON_TEXT: Record<SignOutReason, string> = {
  "signed-out": "You signed out",
  "session-ended": "The server ended the session",
  "no-fluffybot": "No FluffyBot running in GMI",
  "key-refused": "GMI key refused",
};

export function describeSignOuts(log: SignOutLog, now = Date.now()): string {
  const day = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");
  const lines = [`Since ${day(log.since)} UTC: ${forcedSignOuts(log)} forced, ${forcedSignOutsPerWeek(log, now).toFixed(1)} a week.`];
  for (const reason of REASONS) if (log.counts[reason]) lines.push(`${REASON_TEXT[reason]}: ${log.counts[reason]}`);
  if (log.recent.length) lines.push("", "Latest:", ...log.recent.slice(-5).reverse().map((entry) => `${day(entry.at)} · ${REASON_TEXT[entry.reason]}`));
  return lines.join("\n");
}
