import path from "node:path";
import { PRODUCT_ID } from "./brand.generated.mjs";
import { LEGACY_COMPANION_DIR_NAMES, LEGACY_DATA_DIR_NAMES } from "./legacy-names.generated.mjs";

/** The default data folder's name in the home folder; a named local environment's folder is `<name>-<slug>`. */
export const DATA_DIR_NAME = `.${PRODUCT_ID}`;

/** Other folders in the home folder that share an earlier data folder's name as a prefix, and are not data folders. */
const NOT_DATA_DIRS = new Set(LEGACY_COMPANION_DIR_NAMES);

function suffixAfter(name, base) {
  if (name === base) return "";
  return name.startsWith(`${base}-`) ? name.slice(base.length) : null;
}

function inHome(dir, home) {
  return path.dirname(path.resolve(dir)) === path.resolve(home);
}

/** The data folder in `home` unless one is named. */
export function defaultDataDir(home) {
  return path.join(home, DATA_DIR_NAME);
}

/**
 * Where an earlier version kept `dir`, newest first, when `dir` is one of the home folder's data folders (the default or
 * a named environment's); none for a folder anywhere else, which is used where it is.
 */
export function legacyDataDirsFor(dir, home) {
  const suffix = inHome(dir, home) ? suffixAfter(path.basename(dir), DATA_DIR_NAME) : null;
  if (suffix === null) return [];
  return LEGACY_DATA_DIR_NAMES.map((name) => `${name}${suffix}`).filter((name) => !NOT_DATA_DIRS.has(name)).map((name) => path.join(home, name));
}

/** The path a home-folder data folder saved under an earlier name has now; any other path unchanged. */
export function currentDataDirFor(dir, home) {
  if (typeof dir !== "string" || !inHome(dir, home) || NOT_DATA_DIRS.has(path.basename(dir))) return dir;
  for (const name of LEGACY_DATA_DIR_NAMES) {
    const suffix = suffixAfter(path.basename(dir), name);
    if (suffix !== null) return path.join(home, `${DATA_DIR_NAME}${suffix}`);
  }
  return dir;
}
