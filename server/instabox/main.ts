// Starts the Boat-compatible instabox adapter: `pnpm instabox-adapter`, then run the server with
// FLUFFYBOT_BOAT_API=http://127.0.0.1:<port> and the adapter token as its Boat API key.
import { pathToFileURL } from "node:url";

import { adoptLegacyEnv } from "../../shared/brand.ts";
import { adapterToken, LOOPBACK, optionalBool, optionalInt } from "../agentbox/adapter-env.ts";
import { type InstaboxAdapterOptions, startInstaboxAdapter } from "./adapter.ts";
import { EXEC_MAX_SECONDS, INSTABOX_API, InstaboxClient } from "./client.ts";

export interface InstaboxEnvConfig {
  apiKey: string;
  baseUrl: string;
  host: string;
  port: number;
  adapter: Omit<InstaboxAdapterOptions, "client">;
}

/** Throws one message naming every missing or invalid variable; never echoes a secret's value. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): InstaboxEnvConfig {
  const problems: string[] = [];
  const apiKey = env.INSTABOX_API_KEY?.trim() ?? "";
  if (!apiKey) problems.push("INSTABOX_API_KEY is not set (an instabox API key with machines:read, machines:write and machines:delete)");
  const token = adapterToken(env, problems);
  const read = <T>(parse: () => T): T | undefined => {
    try {
      return parse();
    } catch (error) {
      problems.push((error as Error).message);
      return undefined;
    }
  };
  const port = read(() => optionalInt(env, "FLUFFYBOT_ADAPTER_PORT", 1, 65_535)) ?? 8790;
  const commandMaxSeconds = read(() => optionalInt(env, "FLUFFYBOT_ADAPTER_COMMAND_MAX_SECONDS", 5, EXEC_MAX_SECONDS));
  const vcpus = read(() => optionalInt(env, "FLUFFYBOT_INSTABOX_VCPUS", 1, 64));
  const memMiB = read(() => optionalInt(env, "FLUFFYBOT_INSTABOX_MEM_MIB", 1024, 1_048_576));
  if ((vcpus === undefined) !== (memMiB === undefined)) problems.push("FLUFFYBOT_INSTABOX_VCPUS and FLUFFYBOT_INSTABOX_MEM_MIB go together (a size of your plan)");
  // instabox takes 300-1800 in whole minutes, or 0 for off where the plan allows; the free plan only its default.
  const autoSuspendAfterSeconds = read(() => optionalInt(env, "FLUFFYBOT_INSTABOX_AUTO_SUSPEND_SECONDS", 0, 1800));
  if (autoSuspendAfterSeconds !== undefined && autoSuspendAfterSeconds !== 0 && (autoSuspendAfterSeconds < 300 || autoSuspendAfterSeconds % 60)) {
    problems.push("FLUFFYBOT_INSTABOX_AUTO_SUSPEND_SECONDS must be 0 or whole minutes from 300 to 1800");
  }
  const desktopViewOnly = read(() => optionalBool(env, "FLUFFYBOT_INSTABOX_DESKTOP_VIEW_ONLY"));
  const desktopTtlSeconds = read(() => optionalInt(env, "FLUFFYBOT_INSTABOX_DESKTOP_TTL_SECONDS", 60, 86_400));
  const templateId = env.FLUFFYBOT_INSTABOX_TEMPLATE?.trim() || undefined;
  const snapshotId = env.FLUFFYBOT_INSTABOX_SNAPSHOT?.trim() || undefined;
  if (templateId && snapshotId) problems.push("set FLUFFYBOT_INSTABOX_TEMPLATE or FLUFFYBOT_INSTABOX_SNAPSHOT, not both");
  if (problems.length) throw new Error(`instabox adapter is not configured:\n  - ${problems.join("\n  - ")}`);
  return {
    apiKey,
    baseUrl: env.INSTABOX_API_URL?.trim() || INSTABOX_API,
    host: env.FLUFFYBOT_ADAPTER_HOST?.trim() || "127.0.0.1",
    port,
    adapter: {
      token,
      templateId,
      snapshotId,
      vcpus,
      memMiB,
      autoSuspendAfterSeconds,
      display: env.FLUFFYBOT_INSTABOX_DISPLAY?.trim() || ":1",
      setupCommand: env.FLUFFYBOT_INSTABOX_SETUP_CMD?.trim() || undefined,
      desktopViewOnly,
      desktopTtlSeconds,
      commandMaxSeconds,
    },
  };
}

async function main(): Promise<void> {
  adoptLegacyEnv(process.env);
  let config: InstaboxEnvConfig;
  try {
    config = configFromEnv();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  if (!LOOPBACK.has(config.host)) {
    console.warn(`[instabox-adapter] listening on ${config.host}, not loopback: anything that can reach it and knows the token controls every computer`);
  }
  const client = new InstaboxClient({ apiKey: config.apiKey, baseUrl: config.baseUrl });
  const { server, url } = await startInstaboxAdapter({
    ...config.adapter,
    client,
    host: config.host,
    port: config.port,
    log: (line) => console.log(`[instabox-adapter] ${line}`),
  });
  const source = config.adapter.snapshotId ? `snapshot ${config.adapter.snapshotId}` : `template ${config.adapter.templateId ?? "agent-browser"}`;
  console.log(`[instabox-adapter] cloud computer API on ${url} -> instabox ${client.baseUrl} (${source})`);
  console.log(`[instabox-adapter] run the server with FLUFFYBOT_BOAT_API=${url} and BOX_TOKEN set to FLUFFYBOT_ADAPTER_TOKEN`);
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[instabox-adapter] failed to start: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
