import { PRODUCT_ID } from "./brand.ts";
import { LEGACY_CLIENT_STATE_KEY_PREFIXES } from "./legacy-names.ts";

/** The name a browser-storage key an earlier version wrote has now, or null when the key is not an earlier version's. */
export function currentClientStateKey(key: string): string | null {
  for (const legacy of Object.keys(LEGACY_CLIENT_STATE_KEY_PREFIXES)) {
    if (key.startsWith(legacy)) return LEGACY_CLIENT_STATE_KEY_PREFIXES[legacy] + key.slice(legacy.length);
  }
  return null;
}

/** Set once the earlier versions' keys were copied, so a key the app removes later never comes back from its old copy. */
export const LEGACY_CLIENT_STATE_COPIED = `${PRODUCT_ID}.legacyKeysCopied.v1`;

/**
 * Copies each key an earlier version left in `storage` to its current name unless that name is taken, once; the old
 * keys stay for an older app on the same origin. Of two old keys that now share a name, the newer version's is kept.
 * Returns the keys it wrote.
 */
export function adoptLegacyClientState(storage: Pick<Storage, "length" | "key" | "getItem" | "setItem">): string[] {
  if (storage.getItem(LEGACY_CLIENT_STATE_COPIED) !== null) return [];
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  const written: string[] = [];
  let complete = true;
  for (const legacy of Object.keys(LEGACY_CLIENT_STATE_KEY_PREFIXES)) {
    for (const key of keys) {
      if (!key.startsWith(legacy)) continue;
      const current = LEGACY_CLIENT_STATE_KEY_PREFIXES[legacy] + key.slice(legacy.length);
      const value = storage.getItem(key);
      if (value === null || storage.getItem(current) !== null) continue;
      try {
        storage.setItem(current, value);
        written.push(current);
      } catch {
        complete = false;
      }
    }
  }
  if (complete) storage.setItem(LEGACY_CLIENT_STATE_COPIED, "1");
  return written;
}
