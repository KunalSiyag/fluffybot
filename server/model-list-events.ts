import type { ModelCatalog } from "./contracts.ts";

const listeners = new Set<() => void>();

/** Runs `listener` whenever an engine's model list changed in the background, so the apps can read the lists again. */
export function onModelListChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Tells every listener when `after` offers other models, or another default, than `before`. */
export function noteModelListChange(before: ModelCatalog, after: ModelCatalog): void {
  if (sameModels(before, after)) return;
  for (const listener of listeners) listener();
}

export function sameModels(a: ModelCatalog, b: ModelCatalog): boolean {
  return a.default === b.default && a.options.length === b.options.length && a.options.every((option, index) => option.id === b.options[index]?.id);
}
