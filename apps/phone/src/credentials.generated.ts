// Generated from shared/credentials.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.
import { PRODUCT_ID } from "./brand.generated";
import { LEGACY_PAIRING_CREDENTIAL_PREFIXES, LEGACY_SESSION_TOKEN_PREFIXES } from "./legacy-names.generated";

/** How a server starts the session tokens and the one-time pairing credentials it issues. */
export const SESSION_TOKEN_PREFIX = `${PRODUCT_ID}_sess_`;
export const PAIRING_CREDENTIAL_PREFIX = `${PRODUCT_ID}_pair_`;

/** Every prefix a server of any age has issued them with, current first. */
export const SESSION_TOKEN_PREFIXES: readonly string[] = [SESSION_TOKEN_PREFIX, ...LEGACY_SESSION_TOKEN_PREFIXES];
export const PAIRING_CREDENTIAL_PREFIXES: readonly string[] = [PAIRING_CREDENTIAL_PREFIX, ...LEGACY_PAIRING_CREDENTIAL_PREFIXES];

const BODY = /^[A-Za-z0-9_-]{43}$/;
const startsWithAny = (value: string, prefixes: readonly string[]) => prefixes.find((prefix) => value.startsWith(prefix));

/** Whether `value` is a session token, under any prefix a server has issued one with. */
export function isSessionToken(value: unknown): value is string {
  return typeof value === "string" && startsWithAny(value, SESSION_TOKEN_PREFIXES) !== undefined;
}

/** Whether `value` starts like a pairing credential, under any prefix a server has issued one with. */
export function isPairingCredential(value: unknown): value is string {
  return typeof value === "string" && startsWithAny(value, PAIRING_CREDENTIAL_PREFIXES) !== undefined;
}

/** Whether `value` is a whole pairing credential: a prefix any server has issued, then 43 base64url characters. */
export function isWholePairingCredential(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const prefix = startsWithAny(value, PAIRING_CREDENTIAL_PREFIXES);
  return prefix !== undefined && BODY.test(value.slice(prefix.length));
}
