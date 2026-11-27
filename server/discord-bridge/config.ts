// FluffyBot Discord bridge settings, read once from the environment. The bridge is a separate process that drives a FluffyBot
// server through its client-scope HTTP API, so a leaked bridge credential can chat and answer cards but never change
// settings.
import { adoptLegacyEnv } from "../../shared/brand.ts";
import { DEFAULT_STATE_PATH } from "./state.ts";

export interface BridgeConfig {
  discordToken: string;
  discordAppId: string;
  /** Servers where anyone may @mention the bot. Empty: mentions are accepted in every server the bot is in. */
  guildIds: string[];
  /** Discord user ids allowed to use the computer, answer approval cards and DM the bot. */
  ownerIds: string[];
  /** Mentions per non-owner per window; 0 disables the limit. */
  rateLimit: number;
  rateWindowMs: number;
  serverUrl: string;
  serverToken: string | undefined;
  /** The FluffyBot bot owners talk to (it has the computer). */
  ownerBotId: string | undefined;
  /** The bot public mentions go to; absent means the public is answered by nobody. */
  publicBotId: string | undefined;
  statePath: string;
  pollMs: number;
  /** Give up following a request after this long; the work keeps running on the server. */
  followMs: number;
  /** Public origin of the FluffyBot web app, for "open in FluffyBot" links. */
  publicAppUrl: string | undefined;
}

const ids = (raw: string | undefined): string[] =>
  (raw ?? "").split(/[\s,]+/).map((id) => id.trim()).filter((id) => /^\d{5,25}$/.test(id));

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function serverUrl(env: NodeJS.ProcessEnv): string {
  const raw = env.FLUFFYBOT_URL?.trim() || `http://127.0.0.1:${env.FLUFFYBOT_PORT?.trim() || "8799"}`;
  const url = new URL(raw);
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("FLUFFYBOT_URL must be https:// unless it is this computer");
  }
  return url.origin;
}

function wholeNumber(raw: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

export function readConfig(given: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const env = { ...given };
  adoptLegacyEnv(env);
  const ownerIds = ids(env.DISCORD_OWNER_IDS);
  if (!ownerIds.length) throw new Error("DISCORD_OWNER_IDS must list at least one Discord user id");
  const botId = (name: string) => {
    const value = env[name]?.trim();
    if (value && !/^[\w-]+$/.test(value)) throw new Error(`${name} must be a FluffyBot bot id`);
    return value || undefined;
  };
  if (botId("FLUFFYBOT_PUBLIC_BOT_ID") && botId("FLUFFYBOT_PUBLIC_BOT_ID") === botId("FLUFFYBOT_DISCORD_BOT_ID")) {
    throw new Error("FLUFFYBOT_PUBLIC_BOT_ID must be a separate bot with no computer, not FLUFFYBOT_DISCORD_BOT_ID");
  }
  const publicAppUrl = env.FLUFFYBOT_PUBLIC_APP_URL?.trim();
  if (publicAppUrl && !/^https:\/\/[^/\s]+$/.test(publicAppUrl.replace(/\/$/, ""))) {
    throw new Error("FLUFFYBOT_PUBLIC_APP_URL must be an https origin, such as https://fluffybot.example.com");
  }
  return {
    discordToken: required(env, "DISCORD_BOT_TOKEN"),
    discordAppId: required(env, "DISCORD_APP_ID"),
    guildIds: ids(env.DISCORD_GUILD_IDS),
    ownerIds,
    rateLimit: wholeNumber(env.DISCORD_RATE_LIMIT, "DISCORD_RATE_LIMIT", 5, 0, 1000),
    rateWindowMs: 10 * 60_000,
    serverUrl: serverUrl(env),
    serverToken: env.FLUFFYBOT_TOKEN?.trim() || undefined,
    ownerBotId: botId("FLUFFYBOT_DISCORD_BOT_ID"),
    publicBotId: botId("FLUFFYBOT_PUBLIC_BOT_ID"),
    statePath: env.FLUFFYBOT_DISCORD_STATE?.trim() || DEFAULT_STATE_PATH,
    pollMs: wholeNumber(env.FLUFFYBOT_DISCORD_POLL_MS, "FLUFFYBOT_DISCORD_POLL_MS", 1500, 250, 60_000),
    followMs: wholeNumber(env.FLUFFYBOT_DISCORD_FOLLOW_MINUTES, "FLUFFYBOT_DISCORD_FOLLOW_MINUTES", 45, 1, 24 * 60) * 60_000,
    publicAppUrl: publicAppUrl?.replace(/\/$/, ""),
  };
}
