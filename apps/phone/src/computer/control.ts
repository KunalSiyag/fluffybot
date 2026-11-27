import AsyncStorage from "@react-native-async-storage/async-storage";
import { changeControl, newControlLeaseId } from "../api-computer";
import { PLAIN_NAMES, storageKey } from "../stored-keys";
import type { Session } from "../types";

const STORAGE_KEY = storageKey(PLAIN_NAMES.computerLeases);

type Leases = Record<string, string>;

async function readLeases(): Promise<Leases> {
  try {
    const parsed: unknown = JSON.parse((await AsyncStorage.getItem(STORAGE_KEY)) ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

async function writeLease(botId: string, leaseId: string | null) {
  const leases = await readLeases();
  if (leaseId) leases[botId] = leaseId;
  else delete leases[botId];
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(leases)).catch(() => undefined);
}

export interface HeldControl {
  leaseId: string | null;
}

/** Security: a hold has no expiry on the server and pauses the bot, so every lease this phone takes is persisted until it is released. */
export async function takeControl(session: Session, botId: string): Promise<HeldControl> {
  const leaseId = newControlLeaseId();
  await writeLease(botId, leaseId);
  try {
    const snapshot = await changeControl(session, botId, "take", leaseId);
    if (!snapshot.held) throw new Error("FluffyBot could not confirm computer control.");
    if (!snapshot.owned) await writeLease(botId, null);
    return { leaseId: snapshot.owned ? leaseId : null };
  } catch (cause) {
    await releaseLease(session, botId, leaseId);
    throw cause;
  }
}

export async function releaseLease(session: Session, botId: string, leaseId: string): Promise<void> {
  try {
    await changeControl(session, botId, "release", leaseId);
    await writeLease(botId, null);
  } catch {
    // kept for the next visit
  }
}

export async function giveBackControl(session: Session, botId: string, leaseId: string | null): Promise<void> {
  await changeControl(session, botId, "release");
  if (leaseId) await writeLease(botId, null);
}

export async function releaseStaleLease(session: Session, botId: string): Promise<void> {
  const leaseId = (await readLeases())[botId];
  if (leaseId) await releaseLease(session, botId, leaseId);
}
