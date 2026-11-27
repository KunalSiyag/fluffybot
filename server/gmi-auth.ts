import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface GmiAuthConfig {
  apiBase: string;
  /** sha256 (hex) of the GMI key this container runs on, when it has one (server/fluffybot-launcher.ts). */
  ownKeyHash?: string;
}

/** GMI's Agents API keys are opaque; only length and printability are enforced before offering one to GMI. */
const KEY_PATTERN = /^[\x21-\x7e]{8,256}$/;

const SUCCESS_TTL_MS = 5 * 60_000;
const REFUSAL_TTL_MS = 60_000;

const REFUSED = "that key's GMI account does not run this FluffyBot";

export function gmiAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GmiAuthConfig | null {
  if (env.FLUFFYBOT_GMI_AUTH === "0") return null;
  const ownKeyHash = env.FLUFFYBOT_GMI_KEY_SHA256?.trim().toLowerCase();
  return {
    apiBase: (env.FLUFFYBOT_GMI_AUTH_API ?? "https://api.gmi-serving.com/v1/agents").replace(/\/+$/, ""),
    ...(ownKeyHash && /^[0-9a-f]{64}$/.test(ownKeyHash) ? { ownKeyHash } : {}),
  };
}

export const gmiKeyHash = (key: string): string => createHash("sha256").update(key).digest("hex");

export type GmiVerdict = { ok: true } | { ok: false; status: 401 | 503; error: string };

function runsAt(tasks: unknown, origin: string): boolean {
  if (!Array.isArray(tasks)) return false;
  return tasks.some((task) => {
    const endpoint = (task as { endpoint_url?: unknown } | null)?.endpoint_url;
    if (typeof endpoint !== "string") return false;
    try {
      return new URL(endpoint).origin === origin;
    } catch {
      return false;
    }
  });
}

export function createGmiAuth({ config, fetcher = globalThis.fetch, timeoutMs = 5_000 }: {
  config: GmiAuthConfig;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}) {
  // Security invariant: only the key's hash is ever kept or reported, never the key itself.
  const cache = new Map<string, { verdict: GmiVerdict; until: number }>();

  /**
   * Security: a key signs in only to a FluffyBot its own GMI account runs. Either it is the key this container was
   * started with, or GMI lists, for that key, a task served at `origin`, the public address the request came through.
   * Seeing some deployment is not enough: every account can have one of those.
   */
  const verify = async (key: string, origin: string | null): Promise<GmiVerdict> => {
    if (!KEY_PATTERN.test(key)) return { ok: false, status: 401, error: REFUSED };
    const digest = gmiKeyHash(key);
    if (config.ownKeyHash && timingSafeEqual(Buffer.from(digest), Buffer.from(config.ownKeyHash))) return { ok: true };
    if (!origin) return { ok: false, status: 401, error: REFUSED };
    const held = cache.get(`${digest} ${origin}`);
    if (held && held.until > Date.now()) return held.verdict;
    let verdict: GmiVerdict;
    try {
      const response = await fetcher(`${config.apiBase}/tasks?page_size=100`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": "fluffybot-server" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 200) {
        const body = await response.json().catch(() => null) as { items?: unknown } | null;
        verdict = runsAt(body?.items, origin) ? { ok: true } : { ok: false, status: 401, error: REFUSED };
      } else {
        await response.body?.cancel().catch(() => {});
        verdict = [401, 403, 404].includes(response.status)
          ? { ok: false, status: 401, error: REFUSED }
          : { ok: false, status: 503, error: "GMI could not check that key right now; try again in a moment" };
      }
    } catch {
      return { ok: false, status: 503, error: "GMI could not be reached to check that key; try again in a moment" };
    }
    if (verdict.ok || verdict.status === 401) cache.set(`${digest} ${origin}`, { verdict, until: Date.now() + (verdict.ok ? SUCCESS_TTL_MS : REFUSAL_TTL_MS) });
    return verdict;
  };

  return { verify };
}

/**
 * Security: the first GMI key that signs in to a FluffyBot container becomes its GMI key (inference and cloud computers,
 * read by server/fluffybot-launcher.ts) only while none is saved; a saved key is never replaced, and the file is
 * readable by this user alone.
 */
export function rememberGmiKey(path: string | undefined, key: string): boolean {
  if (!path || !KEY_PATTERN.test(key)) return false;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${key}\n`, { mode: 0o600, flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

const KNOWN_KEYS = 5;

export function readKnownGmiKeys(path: string | undefined): string[] {
  if (!path) return [];
  try {
    return readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter((line) => KEY_PATTERN.test(line));
  } catch {
    return [];
  }
}

/**
 * Security: a key GMI confirmed belongs to the account that runs this FluffyBot, kept so this FluffyBot's backups can be
 * opened with it after the person replaces their key. The newest few are kept, in a file readable by this user alone.
 */
export function rememberKnownGmiKey(path: string | undefined, key: string): void {
  if (!path || !KEY_PATTERN.test(key)) return;
  const keys = [key, ...readKnownGmiKeys(path).filter((known) => known !== key)].slice(0, KNOWN_KEYS);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${keys.join("\n")}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  } catch {
    // a backup still opens with the key this FluffyBot runs on
  }
}
