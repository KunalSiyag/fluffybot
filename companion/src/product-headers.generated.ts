// Generated from shared/product-headers.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.
import { LEGACY_HEADER_DEFAULT_PREFIX, LEGACY_HEADER_PREFIX_EXCEPTIONS, LEGACY_HEADER_PREFIXES } from "./legacy-names.generated.ts";

/** Every HTTP header the product defines starts with this. */
export const HEADER_PREFIX = "x-fluffybot-";

type HeaderBag = Record<string, string | string[] | undefined>;

/** The name an older install sends and reads for a product header given by its current name. */
export function legacyHeaderName(name: string): string {
  const current = name.toLowerCase();
  if (!current.startsWith(HEADER_PREFIX)) return current;
  const rest = current.slice(HEADER_PREFIX.length);
  const prefix = Object.prototype.hasOwnProperty.call(LEGACY_HEADER_PREFIX_EXCEPTIONS, rest) ? LEGACY_HEADER_PREFIX_EXCEPTIONS[rest] : LEGACY_HEADER_DEFAULT_PREFIX;
  return prefix + rest;
}

/** The headers given, each product header also under its older name, for a peer that may be an older install. */
export function withLegacyHeaders<T extends string | string[]>(headers: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = { ...headers };
  for (const [name, value] of Object.entries(headers)) {
    const legacy = legacyHeaderName(name);
    if (legacy !== name.toLowerCase() && !Object.keys(out).some((key) => key.toLowerCase() === legacy)) out[legacy] = value;
  }
  return out;
}

/**
 * Gives every product header an older install sent under an earlier prefix its current name too, unless that is already
 * there, so the rest of the request's handling reads only current names. Node lower-cases incoming header names.
 */
export function adoptLegacyHeaders(headers: HeaderBag): void {
  for (const name of Object.keys(headers)) {
    const prefix = LEGACY_HEADER_PREFIXES.find((candidate) => name.startsWith(candidate));
    if (!prefix) continue;
    const current = HEADER_PREFIX + name.slice(prefix.length);
    if (headers[current] === undefined) headers[current] = headers[name];
  }
}

/** A product header from a response (or a `Headers`), under its current name or the one an older install sends. */
export function readProductHeader(headers: { get(name: string): string | null }, name: string): string | null {
  return headers.get(name) ?? headers.get(legacyHeaderName(name));
}

/** The same from Node's incoming headers. */
export function productHeaderValue(headers: HeaderBag, name: string): string | undefined {
  const value = headers[name.toLowerCase()] ?? headers[legacyHeaderName(name)];
  return Array.isArray(value) ? value[0] : value;
}
