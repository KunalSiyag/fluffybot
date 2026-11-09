import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface GmiAuthConfig {
  apiBase: string;
  deployment: string;
}

/** GMI's Agents API keys are opaque; only length and printability are enforced before offering one to GMI. */
const KEY_PATTERN = /^[\x21-\x7e]{8,256}$/;

const SUCCESS_TTL_MS = 5 * 60_000;
const REFUSAL_TTL_MS = 60_000;

export function gmiAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GmiAuthConfig | null {
  if (env.DOTBOX_GMI_AUTH === "0") return null;
  return {
    apiBase: (env.DOTBOX_GMI_AUTH_API ?? "https://api.gmi-serving.com/v1/agents").replace(/\/+$/, ""),
    deployment: env.DOTBOX_GMI_DEPLOYMENT ?? "dotbox",
  };
}

export type GmiVerdict = { ok: true } | { ok: false; status: 401 | 503; error: string };

export function createGmiAuth({ config, fetcher = globalThis.fetch, timeoutMs = 5_000 }: {
  config: GmiAuthConfig;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}) {
  // Security invariant: only the key's hash is ever kept or reported, never the key itself.
  const cache = new Map<string, { verdict: GmiVerdict; until: number }>();

  const verify = async (key: string): Promise<GmiVerdict> => {
    if (!KEY_PATTERN.test(key)) return { ok: false, status: 401, error: "that key cannot see this Dotbox deployment" };
    const digest = createHash("sha256").update(key).digest("hex");
    const held = cache.get(digest);
    if (held && held.until > Date.now()) return held.verdict;
    let response;
    try {
      response = await fetcher(`${config.apiBase}/deployments/${encodeURIComponent(config.deployment)}`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, status: 503, error: "GMI could not be reached to check that key; try again in a moment" };
    } finally {
      await response?.body?.cancel().catch(() => {});
    }
    const verdict: GmiVerdict = response.status === 200
      ? { ok: true }
      : [401, 403, 404].includes(response.status)
        ? { ok: false, status: 401, error: "that key cannot see this Dotbox deployment" }
        : { ok: false, status: 503, error: "GMI could not check that key right now; try again in a moment" };
    cache.set(digest, { verdict, until: Date.now() + (verdict.ok ? SUCCESS_TTL_MS : REFUSAL_TTL_MS) });
    return verdict;
  };

  return { verify };
}

/**
 * Security: the first GMI key that signs in to a Dotbox container becomes its GMI key (inference and cloud computers,
 * read by server/dotbox-launcher.ts) only while none is saved; a saved key is never replaced, and the file is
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
