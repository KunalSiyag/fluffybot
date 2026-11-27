// Entry point: `pnpm discord`. Reads its settings from the environment (see docs/fluffybot/DISCORD.md) and runs until
// stopped. The FluffyBot token comes from FLUFFYBOT_TOKEN or FLUFFYBOT_TOKEN_FILE, never from the command line.
import "../legacy-env.ts";
import { readFileSync, statSync } from "node:fs";

import { readConfig } from "./config.ts";
import { createDiscordBridge } from "./discord.ts";
import { httpFluffyBotApi, withBotsCache } from "./fluffybot-api.ts";
import { AccessPolicy } from "./policy.ts";
import { fileLinkStore } from "./state.ts";

function log(line: string, detail?: Record<string, unknown>) {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), msg: line, ...detail })}\n`);
}

function tokenFromFile(env: NodeJS.ProcessEnv): string | undefined {
  const path = env.FLUFFYBOT_TOKEN_FILE?.trim();
  if (!path) return undefined;
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} must be readable by you alone (chmod 600)`);
  const token = readFileSync(path, "utf8").trim();
  if (!token) throw new Error(`${path} is empty`);
  return token;
}

async function main() {
  const env = process.env;
  const config = readConfig(env);
  config.serverToken ??= tokenFromFile(env);
  const api = withBotsCache(httpFluffyBotApi(config.serverUrl, config.serverToken), config.pollMs);

  let ownerBotId = config.ownerBotId;
  const refreshOwnerBot = async () => {
    if (config.ownerBotId) return;
    const bots = await api.bots();
    ownerBotId = bots.find((bot) => bot.id !== config.publicBotId)?.id;
  };
  await refreshOwnerBot();
  if (!ownerBotId) log("no FluffyBot bot yet: owners are told to create one first");
  setInterval(() => void refreshOwnerBot().catch(() => undefined), 60_000).unref();

  const policy = new AccessPolicy(config, () => ownerBotId);
  const bridge = createDiscordBridge({ config, api, policy, links: fileLinkStore(config.statePath), log });
  const shutdown = async () => {
    log("stopping");
    await bridge.stop();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  await bridge.start();
  log("FluffyBot Discord bridge running", { server: config.serverUrl, ownerBot: ownerBotId ?? null, publicBot: config.publicBotId ?? null });
}

main().catch((error) => {
  log("could not start", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
