// The sidecar's own state directory, never the harness's ~/.fluffybot.
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { LEGACY_COMPANION_DIR_NAMES } from "./legacy-names.generated.ts";

const DIR_NAME = ".fluffybot-companion";
/** FLUFFYBOT_COMPANION_DIR isolates a test rig from a real paired fleet. */
export const DATA_DIR = process.env.FLUFFYBOT_COMPANION_DIR ?? join(homedir(), DIR_NAME);

/**
 * Moves the folder an earlier version kept the paired phones in to `dataDir` when that has the folder's own name and
 * does not exist yet, leaving a link at the old path. Call it before anything reads DATA_DIR.
 */
export function adoptLegacyDataDir(dataDir = DATA_DIR): void {
  if (basename(dataDir) !== DIR_NAME) return;
  try {
    lstatSync(dataDir);
    return;
  } catch {}
  for (const name of LEGACY_COMPANION_DIR_NAMES) {
    const legacy = join(dirname(dataDir), name);
    try {
      if (!lstatSync(legacy).isDirectory()) continue;
      renameSync(legacy, dataDir);
    } catch {
      continue;
    }
    try {
      symlinkSync(process.platform === "win32" ? dataDir : basename(dataDir), legacy, process.platform === "win32" ? "junction" : undefined);
    } catch {}
    return;
  }
}

/** The paired fleet's hashes are an offline target, and the 0755/0644 defaults
 * would publish which phones someone owns to every account on the machine. */
const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

export function ensureDataDir(): void {
  mkdirSync(DATA_DIR, { recursive: true, mode: DIR_MODE });
  // mkdirSync's mode applies only to a directory it creates.
  try {
    chmodSync(DATA_DIR, DIR_MODE);
  } catch {
  }
}

/**
 * Temp sibling, fsync, rename over the target: rename(2) is atomic on one
 * filesystem, so a crash never leaves a truncated device file, which would
 * read as empty and sign every phone out.
 */
export function writeFileAtomic(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    // The mode goes on at creation, so the contents are never readable meanwhile.
    fd = openSync(tmp, "w", FILE_MODE);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, path);
  } catch (e) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
