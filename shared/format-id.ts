import { PRODUCT_ID } from "./brand.ts";
import { LEGACY_FORMAT_ID_PREFIX } from "./legacy-names.ts";

const FORMAT_ID_PREFIX = `${PRODUCT_ID}.`;

/** The current spelling of a format id: one under LEGACY_FORMAT_ID_PREFIX reads as the same format under the current prefix; anything else is returned as it is. */
export function currentFormatId<T>(format: T): T | string {
  return typeof format === "string" && format.startsWith(LEGACY_FORMAT_ID_PREFIX)
    ? FORMAT_ID_PREFIX + format.slice(LEGACY_FORMAT_ID_PREFIX.length)
    : format;
}

/** A parsed document with its `format` read under the current spelling; a value without an older format id is returned as it is. */
export function withCurrentFormat<T>(value: T): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const format = (value as { format?: unknown }).format;
  const current = currentFormatId(format);
  return current === format ? value : { ...value, format: current };
}
