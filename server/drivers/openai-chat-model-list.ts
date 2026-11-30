import type { ModelCatalog } from "../contracts.ts";
import { noteModelListChange } from "../model-list-events.ts";

const MODEL_LIST_FRESH_MS = 10 * 60_000;
const MODEL_LIST_RETRY_MS = 60_000;
const MODEL_LIST_STATUS_WAIT_MS = 4_000;

export function liveModelList(models: () => ModelCatalog, fetchList: () => Promise<void>) {
  let freshUntil = Date.now() + MODEL_LIST_RETRY_MS;
  let triedAt = Date.now();
  let listing: Promise<void> | undefined;
  const refresh = (): Promise<void> => {
    if (listing) return listing;
    const before = models();
    triedAt = Date.now();
    listing = fetchList().catch(() => {}).finally(() => {
      freshUntil = Date.now() + (models() === before ? MODEL_LIST_RETRY_MS : MODEL_LIST_FRESH_MS);
      noteModelListChange(before, models());
      listing = undefined;
    });
    return listing;
  };
  return {
    refresh,
    current(): ModelCatalog {
      if (Date.now() > freshUntil) void refresh();
      return models();
    },
    async beforeStatus(): Promise<void> {
      if (!listing && Date.now() - triedAt < MODEL_LIST_RETRY_MS) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([refresh(), new Promise<void>((resolve) => { timer = setTimeout(resolve, MODEL_LIST_STATUS_WAIT_MS); })]);
      clearTimeout(timer);
    },
  };
}
