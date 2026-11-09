import type { InstanceInfo } from "@/state/store";

export function configuredModelInstances(instances: readonly InstanceInfo[], selectedInstanceId?: string): InstanceInfo[] {
  return collapseBuiltinCodexSignIns(instances.filter((instance) =>
    instance.instanceId === selectedInstanceId
      || (instance.snapshot.state === "available" && (instance.models.options.length > 0 || instance.snapshot.chatgptPlan === true))), selectedInstanceId);
}

/** The fleet ships two built-in sign-in paths ("codex" and "chatgpt") for the same Codex models; the UI presents one Codex entry. */
export function collapseBuiltinCodexSignIns(instances: readonly InstanceInfo[], selectedInstanceId?: string): InstanceInfo[] {
  const isBuiltin = (instance: InstanceInfo) => instance.instanceId === "codex" || instance.instanceId === "chatgpt";
  const builtins = instances.filter(isBuiltin);
  if (builtins.length === 0) return [...instances];
  const authenticated = builtins.filter((instance) => instance.snapshot.authenticated === true);
  const keep = builtins.find((instance) => instance.instanceId === selectedInstanceId)
    ?? (authenticated.length === 1 ? authenticated[0] : undefined)
    ?? builtins.find((instance) => instance.instanceId === "codex")
    ?? builtins[0]!;
  const merged = keep.displayName === "Codex" ? keep : { ...keep, displayName: "Codex" };
  return instances.filter((instance) => instance === keep || !isBuiltin(instance)).map((instance) => (instance === keep ? merged : instance));
}

export function isCustomOnly(instance: { access?: InstanceInfo["access"] } | undefined): boolean {
  return instance?.access === "custom";
}

export type SignInFamily = "claude" | "openai";

export function signInFamily(instance: { driverKind: string; access?: InstanceInfo["access"] } | undefined): SignInFamily | undefined {
  if (!instance || instance.access === "api") return undefined;
  if (instance.driverKind === "claudeAgent") return "claude";
  if (instance.driverKind === "codex") return "openai";
  return undefined;
}

export const SIGN_IN_FAMILY_LABEL: Record<SignInFamily, string> = { claude: "Claude", openai: "OpenAI" };

export function isClaudeAccount(instance: { driverKind: string; access?: InstanceInfo["access"] } | undefined): boolean {
  return signInFamily(instance) === "claude";
}

export function splitEngineRail<T>(instances: readonly T[]): {
  subscription: T[];
  api: T[];
  custom: T[];
} {
  const subscription: T[] = [];
  const api: T[] = [];
  const custom: T[] = [];
  for (const instance of instances) {
    const access = (instance as { access?: InstanceInfo["access"] }).access;
    if (access === "custom") custom.push(instance);
    else if (access === "api") api.push(instance);
    else subscription.push(instance);
  }
  return { subscription, api, custom };
}
