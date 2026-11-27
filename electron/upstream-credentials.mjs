import { PRODUCT_ID } from "./brand.generated.mjs";
import { LEGACY_CONTROL_PLANE_SERVICES, UPSTREAM_TOKEN_PREFIXES } from "./legacy-names.generated.mjs";

const hasPrefixAndBody = (value, prefixes, body) =>
  typeof value === "string" && prefixes.some((prefix) => value.startsWith(prefix) && body.test(value.slice(prefix.length)));
const TOKEN_BODY = /^[A-Za-z0-9_-]{43}$/;

/** A companion control plane's installation credential (`<prefix><22 chars>.<43 chars>`), as this product's or the upstream's issues it. */
export const isInstallationCredential = (value) =>
  hasPrefixAndBody(value, [`${PRODUCT_ID}_install_`, UPSTREAM_TOKEN_PREFIXES.installation], /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
/** The upstream Cloud's one-time token for a desktop's X relay, and for its pages. */
export const isDesktopRelayToken = (value) => hasPrefixAndBody(value, [UPSTREAM_TOKEN_PREFIXES.desktopRelay, `${PRODUCT_ID}_xd_`], TOKEN_BODY);
export const isPagesToken = (value) => hasPrefixAndBody(value, [UPSTREAM_TOKEN_PREFIXES.pages, `${PRODUCT_ID}_pd_`], TOKEN_BODY);
/** What a companion control plane answers its health check as. */
export const CONTROL_PLANE_SERVICES = [`${PRODUCT_ID}-control-plane`, ...LEGACY_CONTROL_PLANE_SERVICES];
