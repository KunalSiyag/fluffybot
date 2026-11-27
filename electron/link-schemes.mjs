import { PRODUCT_ID } from "./brand.generated.mjs";
import { LEGACY_LINK_SCHEMES } from "./legacy-names.generated.mjs";

/** The app's own link schemes. Links are written with the first; the earlier ones stay readable because saved
 * messages, bookmarks and other programs hold links under them. */
export const LINK_SCHEMES = [PRODUCT_ID, ...LEGACY_LINK_SCHEMES];

/** `rest` as a link under the written scheme: appLink("cloud") is fluffybot://cloud. */
export const appLink = (rest) => `${LINK_SCHEMES[0]}://${rest}`;

/** Every spelling of `rest` as one of the app's links, the written one first. */
export const appLinks = (rest) => LINK_SCHEMES.map((scheme) => `${scheme}://${rest}`);
