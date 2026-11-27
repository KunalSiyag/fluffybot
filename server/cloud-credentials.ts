import { PRODUCT_ID } from "../shared/brand.ts";
import { UPSTREAM_TOKEN_PREFIXES } from "../shared/legacy-names.ts";

type CloudCredentialKind = Exclude<keyof typeof UPSTREAM_TOKEN_PREFIXES, "installation">;

const CURRENT_PREFIXES: Record<CloudCredentialKind, string> = {
  includedAi: `${PRODUCT_ID}_ai_`, desktopRelay: `${PRODUCT_ID}_xd_`, pages: `${PRODUCT_ID}_pd_`, hostedWorkspace: `${PRODUCT_ID}_workspace_`,
};

/** Whether `value` is a Cloud credential of this kind: the upstream Cloud's prefix, or this product's, then 43 base64url characters. */
export function isCloudCredential(kind: CloudCredentialKind, value: unknown): value is string {
  if (typeof value !== "string") return false;
  const prefix = [UPSTREAM_TOKEN_PREFIXES[kind], CURRENT_PREFIXES[kind]].find((candidate) => value.startsWith(candidate));
  return prefix !== undefined && /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length));
}
