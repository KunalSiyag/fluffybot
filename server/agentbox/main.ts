// Starts the Boat-compatible Agentbox adapter: `pnpm agentbox-adapter`, then run the server with
// FLUFFYBOT_BOAT_API=http://127.0.0.1:<port> and the adapter token as its Boat API key.
import { pathToFileURL } from "node:url";

import { AgentboxClient } from "./client.ts";
import { AgentboxV2Client, type TemplateSpec, templateSpecFromEnv } from "./client-v2.ts";
import { startAdapter } from "./adapter.ts";
import type { AdapterOptions } from "./adapter-options.ts";
import { sandboxCommand } from "../sandbox-commands.ts";
import { adoptLegacyEnv } from "../../shared/brand.ts";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
/** Chrome takes about 20 s to start on a 2 vCPU sandbox, so it starts as soon as a computer is reachable. */
export const DEFAULT_WARM_COMMAND = `b=${sandboxCommand("browser")}; if [ -n "$b" ]; then pgrep -x chrome >/dev/null || "$b" about:blank; fi`;

export interface AdapterEnvConfig {
  apiKey: string;
  version: "v1" | "v2";
  baseUrl?: string;
  host: string;
  port: number;
  adapter: Omit<AdapterOptions, "client">;
  /** Set when the Template may be registered in an account that has none (FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE, v2). */
  template?: TemplateSpec;
}

function optionalInt(env: NodeJS.ProcessEnv, name: string, min: number, max: number): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

function optionalBool(env: NodeJS.ProcessEnv, name: string): boolean | undefined {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new Error(`${name} must be true or false`);
}

/** Throws one message naming every missing or invalid variable; never echoes a secret's value. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AdapterEnvConfig {
  const problems: string[] = [];
  const apiKey = env.GMI_AGENTBOX_API_KEY?.trim() ?? "";
  const agent = env.FLUFFYBOT_AGENTBOX_AGENT?.trim() ?? "";
  const token = env.FLUFFYBOT_ADAPTER_TOKEN?.trim() ?? "";
  if (!apiKey) problems.push("GMI_AGENTBOX_API_KEY is not set (your GMI Agentbox API key)");
  if (!agent) problems.push("FLUFFYBOT_AGENTBOX_AGENT is not set (the Agentbox agent or v2 template sandboxes launch from)");
  if (!token) problems.push("FLUFFYBOT_ADAPTER_TOKEN is not set (the shared secret the server uses as its Boat API key)");
  else if (token.length < 16) problems.push("FLUFFYBOT_ADAPTER_TOKEN must be at least 16 characters");

  const rawVersion = (env.GMI_AGENTBOX_API_VERSION?.trim() || "v2").toLowerCase();
  if (rawVersion !== "v1" && rawVersion !== "v2") problems.push("GMI_AGENTBOX_API_VERSION must be v1 or v2");
  const version: "v1" | "v2" = rawVersion === "v1" ? "v1" : "v2";

  let port = 8790;
  let timeoutSeconds: number | undefined;
  let desktopPort: number | undefined;
  let commandMaxSeconds: number | undefined;
  let autoPause: boolean | undefined;
  let secure: boolean | undefined;
  let snapshots: boolean | undefined;
  let snapshotLeadSeconds: number | undefined;
  let shellChannel: boolean | undefined;
  try {
    port = optionalInt(env, "FLUFFYBOT_ADAPTER_PORT", 1, 65_535) ?? 8790;
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    // v2 caps a sandbox lifetime at 24 h and defaults an omitted one to 300 s.
    timeoutSeconds = version === "v2"
      ? optionalInt(env, "FLUFFYBOT_AGENTBOX_TIMEOUT_SECONDS", 60, 86_400)
      : optionalInt(env, "FLUFFYBOT_AGENTBOX_TIMEOUT_SECONDS", 60, 30 * 24 * 3600);
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    autoPause = optionalBool(env, "FLUFFYBOT_AGENTBOX_AUTO_PAUSE");
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    secure = optionalBool(env, "FLUFFYBOT_AGENTBOX_SECURE");
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    snapshots = optionalBool(env, "FLUFFYBOT_AGENTBOX_SNAPSHOTS");
    if (snapshots && version === "v1") problems.push("FLUFFYBOT_AGENTBOX_SNAPSHOTS needs GMI_AGENTBOX_API_VERSION=v2");
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    shellChannel = optionalBool(env, "FLUFFYBOT_AGENTBOX_SHELL_CHANNEL");
    if (shellChannel && version === "v1") problems.push("FLUFFYBOT_AGENTBOX_SHELL_CHANNEL needs GMI_AGENTBOX_API_VERSION=v2");
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    snapshotLeadSeconds = optionalInt(env, "FLUFFYBOT_AGENTBOX_SNAPSHOT_LEAD_SECONDS", 900, 12 * 3600);
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    desktopPort = optionalInt(env, "FLUFFYBOT_AGENTBOX_DESKTOP_PORT", 1, 65_535);
  } catch (error) {
    problems.push((error as Error).message);
  }
  try {
    commandMaxSeconds = optionalInt(env, "FLUFFYBOT_ADAPTER_COMMAND_MAX_SECONDS", 5, 24 * 3600);
  } catch (error) {
    problems.push((error as Error).message);
  }
  if (problems.length) throw new Error(`Agentbox adapter is not configured:\n  - ${problems.join("\n  - ")}`);

  const template = version === "v2" ? templateSpecFromEnv(env, agent) : undefined;
  return {
    ...(template ? { template } : {}),
    apiKey,
    version,
    baseUrl: env.GMI_AGENTBOX_BASE_URL?.trim() || undefined,
    host: env.FLUFFYBOT_ADAPTER_HOST?.trim() || "127.0.0.1",
    port,
    adapter: {
      token,
      agent,
      instanceType: env.FLUFFYBOT_AGENTBOX_INSTANCE?.trim() || "gmi.sandbox.small",
      snapshotId: env.FLUFFYBOT_AGENTBOX_SNAPSHOT?.trim() || undefined,
      idc: env.FLUFFYBOT_AGENTBOX_IDC?.trim() || undefined,
      timeoutSeconds,
      autoPause,
      secure,
      desktopUrlTemplate: env.FLUFFYBOT_AGENTBOX_DESKTOP_URL?.trim() || undefined,
      desktopPort,
      resumeCommand: env.FLUFFYBOT_AGENTBOX_RESUME_CMD?.trim() || undefined,
      snapshots: snapshots ?? version === "v2",
      snapshotLeadSeconds,
      shellChannel: shellChannel ?? version === "v2",
      warmCommand: env.FLUFFYBOT_AGENTBOX_WARM_CMD === undefined ? DEFAULT_WARM_COMMAND : env.FLUFFYBOT_AGENTBOX_WARM_CMD.trim() || undefined,
      commandMaxMs: commandMaxSeconds ? commandMaxSeconds * 1_000 : undefined,
    },
  };
}

/** A new GMI account has no Template for the bots' computer; this registers it once, retrying a GMI hiccup. */
export async function registerTemplate(
  client: Pick<AgentboxV2Client, "ensureTemplate">,
  template: TemplateSpec,
  { log = (line: string) => console.log(`[agentbox-adapter] ${line}`), sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)), attempts = 5 } = {},
): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const outcome = await client.ensureTemplate(template);
      log(outcome === "exists"
        ? `template ${template.name} is in this account`
        : `registered template ${template.name} from ${template.image}; GMI builds it in a few minutes, and computers start once it is ready`);
      return;
    } catch (error) {
      log(`could not register template ${template.name} (attempt ${attempt} of ${attempts}): ${error instanceof Error ? error.message : String(error)}`);
      if (attempt < attempts) await sleep(30_000 * attempt);
    }
  }
}

async function main(): Promise<void> {
  adoptLegacyEnv(process.env);
  let config: AdapterEnvConfig;
  try {
    config = configFromEnv();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  if (!LOOPBACK.has(config.host)) {
    console.warn(`[agentbox-adapter] listening on ${config.host}, not loopback: anything that can reach it and knows the token controls every sandbox`);
  }
  const client = config.version === "v2"
    ? new AgentboxV2Client({ apiKey: config.apiKey, baseUrl: config.baseUrl, defaultTimeoutSeconds: config.adapter.timeoutSeconds })
    : new AgentboxClient({ apiKey: config.apiKey, baseUrl: config.baseUrl });
  const { server, url } = await startAdapter({
    ...config.adapter,
    client,
    host: config.host,
    port: config.port,
    log: (line) => console.log(`[agentbox-adapter] ${line}`),
  });
  console.log(`[agentbox-adapter] cloud computer API on ${url} -> Agentbox ${config.version} ${client.baseUrl} (${config.version === "v2" ? "template" : "agent"} ${config.adapter.agent}, snapshots ${config.adapter.snapshots ? "on" : "off"}, shell channel ${config.adapter.shellChannel ? "on" : "off"})`);
  console.log(`[agentbox-adapter] run the server with FLUFFYBOT_BOAT_API=${url} and BOX_TOKEN set to FLUFFYBOT_ADAPTER_TOKEN`);
  if (config.template && client instanceof AgentboxV2Client) void registerTemplate(client, config.template);
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[agentbox-adapter] failed to start: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
