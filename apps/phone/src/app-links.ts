import { PRODUCT_ID } from "./brand.generated";
import { LEGACY_LINK_SCHEMES } from "./legacy-names.generated";

/** A link to a chat or a bot in this FluffyBot, as messages carry them: fluffybot://thread/<id>?bot=<id> or fluffybot://bot/<id>. */
export type AppLink = { kind: "thread"; threadId: string; botId?: string } | { kind: "bot"; botId: string };

/** The earlier schemes are read too: messages and codes made before still carry them. */
const SCHEMES = [PRODUCT_ID, ...LEGACY_LINK_SCHEMES].join("|");
const LINK = new RegExp(`^(?:${SCHEMES}):\\/\\/(thread|bot)\\/([^/?#]+)(?:\\?bot=([^&#]+))?$`, "i");
const PAIR = new RegExp(`^(?:${SCHEMES}):\\/\\/pair\\/?\\?([^#]*)$`, "i");
const ID_LIMIT = 256;

function id(encoded: string | undefined): string | null {
  if (!encoded) return null;
  let value: string;
  try {
    value = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  if (!value || value.length > ID_LIMIT || value.includes("/")) return null;
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) return null;
  }
  return value;
}

export function parseAppLink(href: string): AppLink | null {
  const match = LINK.exec(href.trim());
  if (!match) return null;
  const [, kind, first, bot] = match;
  const target = id(first);
  if (!target) return null;
  if (kind!.toLowerCase() === "bot") return bot === undefined ? { kind: "bot", botId: target } : null;
  if (bot === undefined) return { kind: "thread", threadId: target };
  const owner = id(bot);
  return owner ? { kind: "thread", threadId: target, botId: owner } : null;
}

export function isPairLink(href: string): boolean {
  return PAIR.test(href.trim());
}

function queryField(query: string, name: string): string | null {
  for (const field of query.split("&")) {
    if (!field.startsWith(`${name}=`)) continue;
    try {
      return decodeURIComponent(field.slice(name.length + 1)).trim() || null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * A server's pairing link, `<scheme>://pair?address=<origin>&token=<credential>` (a typed `code` in place of `token`
 * also works): where to sign in, and what to redeem there. Null for anything else, including the desktop companion's
 * links, whose address is a `host:port` this app cannot sign in to.
 */
export function parsePairLink(href: string): { origin: string; code: string } | null {
  const match = PAIR.exec(href.trim());
  if (!match) return null;
  const query = match[1]!;
  const address = queryField(query, "address");
  const code = queryField(query, "token") ?? queryField(query, "code");
  if (!address || !code || !/^https?:\/\//i.test(address)) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) return null;
  return { origin: url.origin, code };
}
