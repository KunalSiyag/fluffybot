import type { KeyProvider } from "../api-providers";
import type { InstanceInfo } from "../types";

export type SignInMethod = NonNullable<InstanceInfo["authentication"]>["method"];
export type PhoneSignInMethod = Exclude<SignInMethod, "browser-pkce">;

export function engineReady(instance: InstanceInfo): boolean {
  if (instance.driverKind === "clineAgent") {
    return instance.snapshot.state === "available" && instance.snapshot.authenticated === true;
  }
  return instance.snapshot.state === "available" && (instance.access === "custom" || instance.snapshot.authenticated !== false);
}

/** ChatGPT-plan sign-in (browser-pkce) finishes on a loopback callback, so the server refuses to start it for a phone. */
export function phoneSignInMethod(instance: InstanceInfo | null | undefined): PhoneSignInMethod | null {
  const method = instance?.authentication?.method;
  if (!instance || !method || method === "browser-pkce" || instance.readOnly || instance.snapshot.authenticationUnavailableReason) return null;
  return method;
}

export function notInstalled(instance: InstanceInfo): boolean {
  const install = instance.install;
  if (instance.snapshot.state !== "unavailable" || instance.cli || !install) return false;
  return install.settings !== "connections" || Boolean(install.server || install.managed);
}

export function installsOnServer(instance: InstanceInfo): boolean {
  return notInstalled(instance) && !instance.readOnly && Boolean(instance.install?.server || instance.install?.managed);
}

export function signedInAs(instance: InstanceInfo): string {
  const account = instance.snapshot.account;
  if (instance.snapshot.authenticated !== true || !account) return "";
  if (account.method === "api-key") return "Using an API key";
  return [account.email, account.organization].filter(Boolean).join(" · ");
}

export interface ProviderStatus {
  ready: boolean;
  text: string;
}

export function providerStatus(instance: InstanceInfo): ProviderStatus {
  if (engineReady(instance)) return { ready: true, text: signedInAs(instance) || "Ready" };
  const unavailable = instance.snapshot.authenticationUnavailableReason;
  if (unavailable) return { ready: false, text: unavailable };
  if (notInstalled(instance)) return { ready: false, text: "Not installed" };
  if (instance.snapshot.state === "unavailable") return { ready: false, text: instance.snapshot.reason || "Not available right now" };
  return { ready: false, text: "Sign-in required" };
}

const INSTANCE_KEYS: Readonly<Record<string, KeyProvider>> = {
  openai: "openai",
  claudeApi: "anthropic",
  xaiApi: "xai",
  grok: "xai",
  openrouter: "openrouter",
  mistral: "mistral",
  cerebras: "cerebras",
  groq: "groq",
  greenference: "greenference",
  meta: "meta",
  deepseek: "deepseek",
  openaiCompat: "openaiCompat",
};

export function keyForInstance(instanceId: string): KeyProvider | undefined {
  return INSTANCE_KEYS[instanceId];
}

export type ProviderGroup = "plan" | "key" | "other";

export interface ProviderEntry {
  key: string;
  title: string;
  group: ProviderGroup;
  instance: InstanceInfo;
  signIn: InstanceInfo | null;
}

const CODEX_IDS = new Set(["codex", "chatgpt"]);

function groupOf(instance: InstanceInfo): ProviderGroup {
  if (instance.access === "api" && keyForInstance(instance.instanceId)) return "key";
  if (instance.access === "subscription" && instance.authentication) return "plan";
  return "other";
}

export function providerEntries(instances: readonly InstanceInfo[]): ProviderEntry[] {
  const codex = instances.find((instance) => instance.instanceId === "codex");
  const chatgpt = instances.find((instance) => instance.instanceId === "chatgpt");
  const shown = [codex, chatgpt].find((instance) => instance && engineReady(instance)) ?? codex ?? chatgpt;
  const entries: ProviderEntry[] = [];
  for (const instance of instances) {
    if (CODEX_IDS.has(instance.instanceId)) {
      if (instance !== shown) continue;
      entries.push({ key: "codex", title: "Codex", group: "plan", instance, signIn: codex ?? null });
      continue;
    }
    entries.push({ key: instance.instanceId, title: instance.displayName, group: groupOf(instance), instance, signIn: instance });
  }
  return entries;
}

export function signedInCount(instances: readonly InstanceInfo[]): number {
  return providerEntries(instances).filter((entry) => entry.instance.access !== "custom" && engineReady(entry.instance)).length;
}

/** Security: only an https address with no embedded login is ever opened; the server checks it is the provider's own page first. */
export function safeLink(value: string | null | undefined): string | null {
  return value && /^https:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/i.test(value) ? value : null;
}
