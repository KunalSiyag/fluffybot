// Generated from shared/brand.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.
import { LEGACY_ENV_PREFIXES, LEGACY_ENV_RENAMES } from "./legacy-names.generated.ts";

/** The product's name wherever a person reads it. */
export const PRODUCT_NAME = "FluffyBot";
/** The product's name in commands, links, files, folders, packages and keys. */
export const PRODUCT_ID = "fluffybot";
/** Every setting the product reads from the environment starts with this. */
export const ENV_PREFIX = "FLUFFYBOT_";

/**
 * Gives every setting still named the old way (an old prefix from LEGACY_ENV_PREFIXES, or a name in LEGACY_ENV_RENAMES)
 * its current name, unless that is already set; the newer of two old spellings wins. Each program calls it once, first,
 * so the rest of the code reads only current names. Returns the names it filled.
 */
export function adoptLegacyEnv(env: Record<string, string | undefined>): string[] {
  const filled: string[] = [];
  const adopt = (current: string, value: string | undefined) => {
    if (value === undefined || env[current] !== undefined) return;
    env[current] = value;
    filled.push(current);
  };
  for (const [old, current] of Object.entries(LEGACY_ENV_RENAMES)) adopt(current, env[old]);
  for (const prefix of LEGACY_ENV_PREFIXES) {
    for (const [name, value] of Object.entries(env)) {
      if (name.startsWith(prefix) && !Object.prototype.hasOwnProperty.call(LEGACY_ENV_RENAMES, name)) adopt(ENV_PREFIX + name.slice(prefix.length), value);
    }
  }
  return filled;
}

/**
 * adoptLegacyEnv, then removes every old name, so a program's own environment, and what the processes it starts inherit,
 * holds each setting once, under its current name. A program's entry point calls it before anything reads a setting.
 */
export function renameLegacyEnv(env: Record<string, string | undefined>): string[] {
  const filled = adoptLegacyEnv(env);
  for (const name of Object.keys(env)) if (isProductEnvName(name) && !name.startsWith(ENV_PREFIX)) delete env[name];
  return filled;
}

/** Whether an environment variable's name is one of the product's own settings, under any name it has had. */
export function isProductEnvName(name: string): boolean {
  return name.startsWith(ENV_PREFIX) || LEGACY_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** The current name of one of the product's own settings, given any name it has had; undefined for every other name. */
export function currentEnvName(name: string): string | undefined {
  if (name.startsWith(ENV_PREFIX)) return name;
  if (Object.prototype.hasOwnProperty.call(LEGACY_ENV_RENAMES, name)) return LEGACY_ENV_RENAMES[name];
  const prefix = LEGACY_ENV_PREFIXES.find((candidate) => name.startsWith(candidate));
  return prefix === undefined ? undefined : ENV_PREFIX + name.slice(prefix.length);
}
