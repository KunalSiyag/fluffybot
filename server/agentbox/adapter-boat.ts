import { PRODUCT_ID } from "../../shared/brand.ts";
import { LEGACY_SANDBOX_MARKS } from "../../shared/legacy-names.ts";
import { randomBytes, randomInt } from "node:crypto";

import type { DeletionOperation } from "./adapter-options.ts";

const BOAT_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

export const BOAT_ID = /^bx_[23456789abcdefghjkmnpqrstuvwxyz]{8}$/;

export const OPERATION_ID = /^bdop_[a-f0-9]{32}$/;

/** The metadata key (value "1") a bot's computer is launched and snapshotted with, then every key that has marked one. */
export const MARK = PRODUCT_ID;

export const MARKS: readonly string[] = [MARK, ...LEGACY_SANDBOX_MARKS];

export const isMarked = (metadata: Record<string, string>) => MARKS.some((mark) => metadata[mark] === "1");

export function newBoatId(): string {
  let id = "bx_";
  for (let i = 0; i < 8; i += 1) id += BOAT_ID_ALPHABET[randomInt(BOAT_ID_ALPHABET.length)];
  return id;
}

/** Agentbox status → Boat state; null means the sandbox is gone for good (Boat would answer 404). */
export function boatStateFor(status: string): string | null {
  switch (status) {
    case "running":
      return "ready";
    case "pausing":
      return "archiving";
    case "paused":
      return "archived";
    case "error":
    case "failed":
      return "error";
    case "stopping":
    case "stopped":
    case "deleting":
    case "deleted":
      return null;
    default:
      // pending, creating, starting, resuming and anything new: still coming up.
      return "provisioning";
  }
}

export function metadataOf(sandbox: { metadata?: unknown }): Record<string, string> {
  const raw = sandbox.metadata;
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

export function validName(name: unknown): name is string {
  return typeof name === "string" && name.length > 0 && name.length <= 100 && !/[\r\n]/.test(name);
}

const MAX_REMEMBERED = 4_096;

/** Map.set that keeps the map to its newest MAX_REMEMBERED keys. */
export function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as K);
}

export function completedDeletion(boxId: string, at: number): DeletionOperation {
  return {
    id: `bdop_${randomBytes(16).toString("hex")}`,
    kind: "sandbox",
    targetId: boxId,
    status: "completed",
    stage: "completed",
    createdAt: new Date(at).toISOString(),
  };
}
