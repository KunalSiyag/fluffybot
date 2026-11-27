// Who may do what through Discord. Owners drive the bot that has a computer and answer its approval cards; anyone else
// in an allowed server gets the public (research-only) bot, rate limited. DMs are owner-only.
import type { BridgeConfig } from "./config.ts";

export type Audience = "owner" | "public";

export interface Inbound {
  userId: string;
  /** null for a DM. */
  guildId: string | null;
  isBot: boolean;
}

export type Admission =
  | { ok: true; audience: Audience; botId: string }
  | { ok: false; reason: "ignored" }
  | { ok: false; reason: "refused"; message: string };

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Records a hit and says whether it is within the limit; the limit 0 means unlimited. */
  take(key: string): boolean {
    if (this.limit === 0) return true;
    const since = this.now() - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((at) => at > since);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(this.now());
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(since);
    return true;
  }

  private prune(since: number): void {
    for (const [key, times] of this.hits) if (!times.some((at) => at > since)) this.hits.delete(key);
  }
}

export class AccessPolicy {
  private readonly owners: ReadonlySet<string>;
  private readonly guilds: ReadonlySet<string>;
  private readonly limiter: RateLimiter;
  private readonly config: Pick<BridgeConfig, "ownerIds" | "guildIds" | "rateLimit" | "rateWindowMs" | "publicBotId">;
  private readonly ownerBotId: () => string | undefined;

  constructor(config: Pick<BridgeConfig, "ownerIds" | "guildIds" | "rateLimit" | "rateWindowMs" | "publicBotId">,
    ownerBotId: () => string | undefined, now: () => number = Date.now) {
    this.config = config;
    this.ownerBotId = ownerBotId;
    this.owners = new Set(config.ownerIds);
    this.guilds = new Set(config.guildIds);
    this.limiter = new RateLimiter(config.rateLimit, config.rateWindowMs, now);
  }

  isOwner(userId: string): boolean {
    return this.owners.has(userId);
  }

  admit(inbound: Inbound): Admission {
    if (inbound.isBot) return { ok: false, reason: "ignored" };
    if (inbound.guildId !== null && this.guilds.size && !this.guilds.has(inbound.guildId)) return { ok: false, reason: "ignored" };
    if (this.isOwner(inbound.userId)) {
      const botId = this.ownerBotId();
      if (!botId) return { ok: false, reason: "refused", message: "FluffyBot has no bot yet. Create one in the FluffyBot app first." };
      return { ok: true, audience: "owner", botId };
    }
    if (inbound.guildId === null) return { ok: false, reason: "ignored" };
    const publicBot = this.config.publicBotId;
    if (!publicBot) return { ok: false, reason: "refused", message: "I only take requests from my owners here." };
    if (!this.limiter.take(inbound.userId)) {
      return { ok: false, reason: "refused", message: "You're asking faster than I can keep up. Try again in a few minutes." };
    }
    return { ok: true, audience: "public", botId: publicBot };
  }
}
