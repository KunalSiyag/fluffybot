import { useEffect, useState } from "react";
import type { UpdaterState } from "@/types/fluffybot";

export type { UpdaterState };

export function useUpdaterState(): UpdaterState | null {
  const [state, setState] = useState<UpdaterState | null>(null);
  useEffect(() => window.fluffybot?.updater?.onState(setState), []);
  return window.fluffybot?.updater ? state : null;
}
