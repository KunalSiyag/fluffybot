/** What the server did on its own after a turn's failure a retry alone could not fix, shown as one notice row. */
export type TurnRecoveryKind = "model" | "safe-request" | "tools" | "context" | "restart";

export interface TurnRecovery {
  kind: TurnRecoveryKind;
  /** kind "model": the model this turn used instead of one its provider no longer serves; the person may keep it. */
  keep?: { instanceId: string; model: string };
}

export function isTurnRecovery(value: unknown): value is TurnRecovery {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { kind, keep } = value as { kind?: unknown; keep?: unknown };
  if (kind !== "model" && kind !== "safe-request" && kind !== "tools" && kind !== "context" && kind !== "restart") return false;
  if (keep === undefined) return true;
  const target = keep as { instanceId?: unknown; model?: unknown } | null;
  return Boolean(target) && typeof target!.instanceId === "string" && typeof target!.model === "string";
}
