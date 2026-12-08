import { PRODUCT_ID } from "./brand.generated";
import { LEGACY_PHONE_KEY_PREFIXES } from "./legacy-names.generated";

/** SecureStore and AsyncStorage, as far as the phone uses them. */
export interface KeyStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** What the phone keeps in the device keychain (expo-secure-store). */
export const SECURE_NAMES = { session: "session", gmiKey: "gmi-key" } as const;

/**
 * What the phone keeps in AsyncStorage. `unsecuredSession` is a sign-in kept there before the keychain held it;
 * `signOuts` is the log of why the phone was signed out.
 */
export const PLAIN_NAMES = { computerLeases: "computer.leases.v1", timeZoneAuto: "tz-auto", unsecuredSession: "session.v1", signOuts: "sign-outs.v1" } as const;

export function storageKey(name: string): string {
  return `${PRODUCT_ID}.${name}`;
}

function legacyStorageKeys(name: string): string[] {
  return LEGACY_PHONE_KEY_PREFIXES.map((prefix) => prefix + name);
}

async function adoptLegacyValue(store: KeyStore, name: string): Promise<void> {
  if ((await store.get(storageKey(name))) !== null) return;
  for (const key of legacyStorageKeys(name)) {
    const value = await store.get(key);
    if (value !== null) return store.set(storageKey(name), value);
  }
}

/**
 * Gives every value an earlier release kept under its own key to the current key, when that holds none yet. The earlier
 * keys stay for an older server's copy of the app, which Expo Go opens in the same scope. A value that cannot be read
 * is left behind rather than keeping the app from starting.
 */
export async function adoptLegacyStorage(secure: KeyStore, plain: KeyStore): Promise<void> {
  for (const name of [SECURE_NAMES.session, SECURE_NAMES.gmiKey]) await adoptLegacyValue(secure, name).catch(() => undefined);
  for (const name of [PLAIN_NAMES.computerLeases, PLAIN_NAMES.timeZoneAuto]) await adoptLegacyValue(plain, name).catch(() => undefined);
}

/** Security: signing out removes a sign-in under every key it has had, so the next start cannot adopt it back. */
export async function forgetStored(store: KeyStore, name: string): Promise<void> {
  await store.remove(storageKey(name));
  for (const key of legacyStorageKeys(name)) await store.remove(key);
}

/** The first value kept for `name` under its current key or an earlier one; all of them are removed. */
export async function takeStored(store: KeyStore, name: string): Promise<string | null> {
  let found: string | null = null;
  for (const key of [storageKey(name), ...legacyStorageKeys(name)]) {
    const value = await store.get(key);
    if (found === null) found = value;
    await store.remove(key);
  }
  return found;
}
