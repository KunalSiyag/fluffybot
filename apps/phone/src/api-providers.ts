import { jsonInit, responseError } from "./api";
import type { AppConnection, PluginServer } from "./api-settings";
import type { AuthFlow, Bot, InstanceInfo, Session } from "./types";

async function call<T>(session: Session, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${session.origin}${path}`, jsonInit(session.token, method, body));
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

const id = encodeURIComponent;
const instancePath = (instanceId: string) => `/api/instances/${id(instanceId)}`;

export async function loadProviderInstances(session: Session, fresh = false): Promise<InstanceInfo[]> {
  const result = await call<{ instances: InstanceInfo[] }>(session, `/api/instances${fresh ? "?fresh=1" : ""}`);
  return result.instances;
}

export async function startProviderSignIn(session: Session, instanceId: string): Promise<AuthFlow> {
  const result = await call<{ auth: AuthFlow }>(session, `${instancePath(instanceId)}/auth/start`, "POST", {});
  return result.auth;
}

export async function loadProviderSignIn(session: Session, instanceId: string, flowId: string): Promise<AuthFlow> {
  const result = await call<{ auth: AuthFlow }>(session, `${instancePath(instanceId)}/auth/status?flowId=${id(flowId)}`);
  return result.auth;
}

export type SignInProof = { code: string } | { callbackUrl: string };

export async function completeProviderSignIn(session: Session, instanceId: string, flowId: string, proof: SignInProof): Promise<void> {
  await call(session, `${instancePath(instanceId)}/auth/complete`, "POST", { flowId, ...proof });
}

export async function cancelProviderSignIn(session: Session, instanceId: string, flowId: string): Promise<void> {
  await call(session, `${instancePath(instanceId)}/auth/cancel`, "POST", { flowId });
}

export async function signOutProvider(session: Session, instanceId: string): Promise<InstanceInfo[]> {
  const result = await call<{ instances: InstanceInfo[] }>(session, `${instancePath(instanceId)}/auth/sign-out`, "POST", {});
  return result.instances;
}

export async function installProvider(session: Session, instanceId: string): Promise<{ instances: InstanceInfo[]; usingAppCopy?: boolean }> {
  return call(session, `${instancePath(instanceId)}/install`, "POST", {});
}

export type EngineCheck = { ok: true } | { ok: false; error: string } | { ok: null };

export async function checkProvider(session: Session, instanceId: string): Promise<EngineCheck> {
  return call(session, `${instancePath(instanceId)}/check`, "POST", {});
}

export type TestableKey = "anthropic" | "openai" | "openrouter" | "openaiCompat" | "xai" | "mistral" | "cerebras" | "groq" | "greenference" | "meta";
export type KeyProvider = TestableKey | "deepseek";

export interface SavedKey {
  configured: boolean;
  last4?: string;
}

export type ProviderKeys = Partial<Record<KeyProvider, SavedKey>> & {
  anthropic?: SavedKey & { everyClaudeBot?: boolean };
  openaiCompat?: SavedKey & { url?: string };
  composio?: SavedKey & { mode?: "managed" | "self-hosted" | "unavailable" };
};

export async function loadProviderKeys(session: Session): Promise<ProviderKeys> {
  return call(session, "/api/config");
}

export async function saveProviderKey(session: Session, provider: KeyProvider, key: string, firstKey: boolean): Promise<ProviderKeys> {
  const value = provider === "anthropic" && firstKey && key ? { key, everyClaudeBot: false } : { key };
  return call(session, "/api/config", "PATCH", { [provider]: value });
}

export type KeyVerdict =
  | { ok: true; check: "authentication" | "models"; models: string[]; freeTier?: boolean }
  | { ok: false; reason: "rejected" | "unreachable" | "unexpected"; status?: number };

export async function testProviderKey(session: Session, provider: TestableKey): Promise<KeyVerdict> {
  return call(session, "/api/keys/test", "POST", { provider });
}

export async function saveComposioKey(session: Session, apiKey: string): Promise<void> {
  await call(session, "/api/config", "PATCH", { composio: { apiKey } });
}

export type EffortLevel = NonNullable<NonNullable<InstanceInfo["capabilities"]>["effortLevels"]>[number];

export interface ModelChoice {
  instanceId: string;
  model: string;
  effort?: EffortLevel;
}

export interface ThreadModelChange {
  modelSelection: ModelChoice;
  updateBotDefault?: true;
  resetApprovalToAsk?: true;
}

export async function setThreadModel(session: Session, botId: string, threadId: string, change: ThreadModelChange): Promise<Bot> {
  const result = await call<{ bot: Bot }>(session, `/api/bots/${id(botId)}/tasks/${id(threadId)}`, "PATCH", {
    ...change,
    requireAvailableModel: true,
  });
  return result.bot;
}

export async function setBotModel(session: Session, botId: string, threadId: string, modelSelection: ModelChoice): Promise<Bot> {
  const result = await call<{ bot: Bot }>(session, `/api/bots/${id(botId)}`, "PATCH", {
    modelSelection,
    threadId,
    requireAvailableModel: true,
  });
  return result.bot;
}

export const ACCOUNT_ALIAS_REQUIRED = "Add an account alias so the existing connection is not replaced";

export async function authorizeAppAccount(session: Session, slug: string, alias?: string): Promise<string> {
  const started = await call<{ url: string }>(session, `/api/connectors/${id(slug)}/authorize`, "POST", alias ? { alias } : {});
  return started.url;
}

export async function loadAppStatus(session: Session, slug: string): Promise<{ configured: boolean; services: Record<string, AppConnection> }> {
  return call(session, `/api/connectors?services=${id(slug)}`);
}

export const PLUGIN_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

export interface NewPlugin {
  name: string;
  url: string;
  authorization?: string;
}

export async function addPlugin(session: Session, plugin: NewPlugin): Promise<PluginServer[]> {
  const result = await call<{ servers: PluginServer[] }>(session, "/api/mcp/servers", "POST", {
    name: plugin.name,
    url: plugin.url,
    ...(plugin.authorization ? { headers: { Authorization: plugin.authorization } } : {}),
  });
  return result.servers;
}

export async function removePlugin(session: Session, name: string): Promise<PluginServer[]> {
  const result = await call<{ servers: PluginServer[] }>(session, `/api/mcp/servers/${id(name)}`, "DELETE");
  return result.servers;
}

export type PluginTest =
  | { ok: true; tools: Array<{ name: string; description?: string }>; total?: number }
  | { ok: false; error: string; auth?: "required"; reason?: "keys" | "unreachable" | "timeout"; status?: number };

export async function testPlugin(session: Session, name: string): Promise<PluginTest> {
  return call(session, `/api/mcp/servers/${id(name)}/test`, "POST", {});
}

export interface PluginSignIn {
  phase: "waiting" | "succeeded" | "failed" | "cancelled" | "expired";
  flowId: string;
  authorizationUrl: string | null;
  expiresAt: string;
  message?: string;
  pasteBack?: boolean;
}

export async function startPluginSignIn(session: Session, name: string): Promise<PluginSignIn> {
  const result = await call<{ auth: PluginSignIn }>(session, `/api/mcp/servers/${id(name)}/sign-in`, "POST", {});
  return result.auth;
}

export async function loadPluginSignIn(session: Session, name: string, flowId: string): Promise<PluginSignIn> {
  const result = await call<{ auth: PluginSignIn }>(session, `/api/mcp/servers/${id(name)}/sign-in/${id(flowId)}`);
  return result.auth;
}

export async function completePluginSignIn(session: Session, name: string, flowId: string, callbackUrl: string): Promise<PluginSignIn> {
  const result = await call<{ auth: PluginSignIn }>(session, `/api/mcp/servers/${id(name)}/sign-in/${id(flowId)}`, "POST", { callbackUrl });
  return result.auth;
}

export async function cancelPluginSignIn(session: Session, name: string, flowId: string): Promise<void> {
  await call(session, `/api/mcp/servers/${id(name)}/sign-in/${id(flowId)}`, "DELETE");
}
