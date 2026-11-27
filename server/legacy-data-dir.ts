import { lstatSync, readFileSync, renameSync, statSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { PRODUCT_ID } from "../shared/brand.ts";
import { LEGACY_DATA_DIR_NAMES } from "../shared/legacy-names.ts";
import { writeFileAtomic } from "./atomic.ts";

/** The data folder an install uses unless one is named. */
export function defaultDataDir(home = homedir()): string {
  return join(home, `.${PRODUCT_ID}`);
}

/** Inside a moved data folder: where it came from, and whether the paths its files store were rebased yet. */
export const MOVE_RECORD = "moved-from.json";

export type MoveRecord = { from: string; pathsRewritten: boolean };

function isFolder(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
export function entryExists(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function readMoves(dataDir: string): MoveRecord[] {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dataDir, MOVE_RECORD), "utf8"));
    if (!isRecord(value) || !Array.isArray(value.moves)) return [];
    return value.moves.filter((move): move is MoveRecord => isRecord(move) && typeof move.from === "string" && isAbsolute(move.from) &&
      typeof move.pathsRewritten === "boolean");
  } catch { return []; }
}
export function writeMoves(dataDir: string, moves: MoveRecord[]): void {
  writeFileAtomic(join(dataDir, MOVE_RECORD), `${JSON.stringify({ moves }, null, 2)}\n`, { mode: 0o600 });
}
export function linkTo(dataDir: string, from: string): void {
  if (process.platform === "win32") symlinkSync(resolve(dataDir), from, "junction");
  else symlinkSync(basename(dataDir), from);
}

/** The folders an earlier version kept this data in: siblings of `dataDir` under the data folder's earlier names, newest first. */
export function legacyDataDirs(dataDir: string): string[] {
  return LEGACY_DATA_DIR_NAMES.map((name) => join(dirname(resolve(dataDir)), name));
}

/**
 * Moves an earlier version's data folder to `dataDir` when `dataDir` has the data folder's own name and does not exist
 * yet, and leaves a link at the old path, so absolute paths that old chat text, engine sessions and other programs hold
 * still open. Returns the folder it moved, or null. A folder named anything else (an old name set by hand included) is
 * used where it is.
 *
 * If the folder cannot be renamed, `dataDir` becomes a link to it instead, so the server never starts on an empty folder.
 */
export function adoptLegacyDataDir(dataDir: string): string | null {
  if (basename(resolve(dataDir)) !== basename(defaultDataDir()) || entryExists(dataDir)) return null;
  const from = legacyDataDirs(dataDir).find(isFolder);
  if (!from) return null;
  writeMoves(from, [...readMoves(from), { from, pathsRewritten: false }]);
  try {
    renameSync(from, dataDir);
  } catch (error) {
    try {
      symlinkSync(process.platform === "win32" ? from : basename(from), dataDir, process.platform === "win32" ? "junction" : undefined);
      return null;
    } catch {
      throw new Error(`could not move the data folder ${from} to ${dataDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try { linkTo(dataDir, from); } catch (error) {
    console.warn(`[data-folder] moved ${from} to ${dataDir}, but could not leave a link at the old path: ${error instanceof Error ? error.message : String(error)}`);
  }
  console.log(`[data-folder] moved ${from} to ${dataDir}; the old path is a link to it`);
  return from;
}

/** The data folder a reader that must not move it looks in: the default, else an earlier version's not moved yet. */
export function existingDataDir(home = homedir()): string {
  const current = defaultDataDir(home);
  if (entryExists(current)) return current;
  return legacyDataDirs(current).find(isFolder) ?? current;
}
