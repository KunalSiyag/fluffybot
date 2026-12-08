import type { InstanceInfo } from "./types";

export function modelLabel(selection: { instanceId: string; model: string } | undefined, instances?: InstanceInfo[]): string {
  if (!selection) return "";
  const instance = instances?.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = selection.model || instance?.models.default || "";
  const option = instance?.models.options.find((candidate) => candidate.id === model);
  return option?.label || model || instance?.displayName || selection.instanceId;
}
