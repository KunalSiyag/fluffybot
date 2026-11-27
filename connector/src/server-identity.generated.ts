// Generated from shared/server-identity.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.
import { PRODUCT_ID } from "./brand.generated.ts";
import { LEGACY_HEALTH_APPS, LEGACY_WELL_KNOWN_PREFIXES } from "./legacy-names.generated.ts";

/** The folder of the server's public, unauthenticated routes. */
export const WELL_KNOWN_PREFIX = `/.well-known/${PRODUCT_ID}/`;
/** Where a server answers its environment descriptor. */
export const ENVIRONMENT_PATH = `${WELL_KNOWN_PREFIX}environment`;
/** What `/api/health` answers as `app`. */
export const HEALTH_APP = PRODUCT_ID;

const HEALTH_APPS: readonly string[] = [HEALTH_APP, ...LEGACY_HEALTH_APPS];

/** Whether a `/api/health` answer comes from this product's server, of any age. */
export function isOwnHealthApp(app: unknown): boolean {
  return typeof app === "string" && HEALTH_APPS.includes(app);
}

/** The path a public route has now, for a request that names it under the folder an older server used. */
export function currentWellKnownPath(path: string): string {
  const legacy = LEGACY_WELL_KNOWN_PREFIXES.find((prefix) => path.startsWith(prefix));
  return legacy ? WELL_KNOWN_PREFIX + path.slice(legacy.length) : path;
}

/** Where to ask a server of any age for a public route given by its current path: that path first. */
export function wellKnownPaths(path: string): string[] {
  if (!path.startsWith(WELL_KNOWN_PREFIX)) return [path];
  return [path, ...LEGACY_WELL_KNOWN_PREFIXES.map((prefix) => prefix + path.slice(WELL_KNOWN_PREFIX.length))];
}
