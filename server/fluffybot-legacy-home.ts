import { lstatSync, renameSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { PRODUCT_ID } from "../shared/brand.ts";
import { LEGACY_STATE_DIR_NAME } from "../shared/legacy-names.ts";
import { adoptLegacyDataDir, defaultDataDir, legacyDataDirs, linkTo } from "./legacy-data-dir.ts";

/** The folder a box's launcher keeps its own state in, inside the data folder. */
export const STATE_DIR_NAME = PRODUCT_ID;

function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function isFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Renames the folder `from` to its sibling `to` when `to` is missing, and leaves a link at `from` pointing where `to`
 * will be once in place (`settled`), not where it is now.
 */
function moveLeavingLink(from: string, to: string, settled: (path: string) => string = (path) => path): string | null {
  if (present(to) || !isFolder(from)) return null;
  renameSync(from, to);
  linkTo(settled(to), from);
  return `${from} -> ${to}`;
}

/** The launcher's state folder under its earlier name, renamed in place when the current one is missing. */
function adoptLegacyStateDir(stateDir: string, settled?: (path: string) => string): string | null {
  return moveLeavingLink(join(dirname(stateDir), LEGACY_STATE_DIR_NAME), stateDir, settled);
}

/**
 * At a box's start, before anything reads its home: the data folder an older release left beside the default one, and
 * the launcher's state folder inside it, take their current names on the same disk. A link stays at each old name, so
 * paths the older release stored still resolve (the server rebases them later) and an older release started on this
 * disk again still finds its data. Nothing moves when the current folder exists. Returns the moves made.
 */
export function adoptLegacyHome(home: string, dataDir: string, stateDir: string): string[] {
  const moved: string[] = [];
  if (resolve(dataDir) === resolve(defaultDataDir(home))) {
    const from = adoptLegacyDataDir(dataDir);
    if (from) moved.push(`${from} -> ${dataDir}`);
  }
  const state = adoptLegacyStateDir(stateDir);
  if (state) moved.push(state);
  return moved;
}

/**
 * The same for a home that arrived in `staging` (an archive from an older box, or an older backup) and is about to
 * replace the one at `root`: names inside it are made current before it moves in, so it lands where this release reads.
 * Each link left at an old name points into `root` already: a Windows junction holds an absolute path, and one into
 * `staging` would dangle once the staging folder is gone.
 */
export function adoptLegacyLayout(staging: string, root: string, stateDir: string): void {
  const stagedState = join(staging, relative(root, stateDir));
  const stagedData = dirname(stagedState);
  const settled = (path: string) => join(root, relative(staging, path));
  if (resolve(dirname(stateDir)) === resolve(defaultDataDir(root))) {
    const legacy = legacyDataDirs(stagedData).find(isFolder);
    if (legacy) moveLeavingLink(legacy, stagedData, settled);
  }
  adoptLegacyStateDir(stagedState, settled);
}
