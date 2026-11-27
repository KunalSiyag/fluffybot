import { spawnSync } from "node:child_process";
import { closeSync, openSync, realpathSync } from "node:fs";

/** flock(1)'s exit status when another process holds the lock (its --conflict-exit-code). */
const VOLUME_HELD = 75;
const heldVolumes = new Set<string>();

export type VolumeLock = (fd: number) => { status: number | null; error?: Error; stderr?: string };

const flockVolume: VolumeLock = (fd) => spawnSync("/usr/bin/flock", ["--exclusive", "--nonblock", "--conflict-exit-code", String(VOLUME_HELD), "3"],
  { stdio: ["ignore", "ignore", "pipe", fd], encoding: "utf8", timeout: 10_000 });

export type VolumeLockResult = { ok: true } | { ok: false; busy: boolean; why: string };

/**
 * Locks the volume for as long as this process lives. Docker lets any number of containers mount one volume, each in its
 * own pid namespace, so no pid or lease record can tell a live home from a dead one; a kernel lock on the volume can,
 * and the kernel drops it when this process dies. The lock is flock(2) on the volume's root, an inode `fluffy` cannot
 * replace. flock(1) takes it on this process's own open descriptor, which keeps it after flock exits.
 */
export function lockVolume(home: string, lock: VolumeLock = flockVolume): VolumeLockResult {
  const root = realpathSync(home);
  if (heldVolumes.has(root)) return { ok: true };
  const fd = openSync(root, "r");
  const result = lock(fd);
  if (result.status === 0) {
    heldVolumes.add(root);
    return { ok: true };
  }
  closeSync(fd);
  if (result.status === VOLUME_HELD) return { ok: false, busy: true, why: "another process holds it" };
  return { ok: false, busy: false, why: result.error?.message ?? (String(result.stderr ?? "").trim().split("\n")[0] || `exit ${result.status}`) };
}

/** `lockVolume`, or refuses: a second home on the same volume must never start. */
export function holdVolume(home: string, lock: VolumeLock = flockVolume): void {
  const locked = lockVolume(home, lock);
  if (locked.ok) return;
  if (locked.busy) throw new Error("Another FluffyBot home is already running on this volume. No data was changed.");
  throw new Error(`This home could not lock its volume (${locked.why}), so it will not start: another home might be using it. No data was changed.`);
}
