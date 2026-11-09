import { useCallback, useEffect, useRef, useState } from "react";
import { computerScreenshot, type ComputerFrame } from "../api-computer";
import { errorText, getState } from "../store";

export interface Snapshot {
  uri: string;
  at: number;
}

const POLL_MS = 3_000;
const RETRY_MS = 6_000;
const latest = new Map<string, Snapshot>();

function frameUri(frame: ComputerFrame): string {
  return `data:image/${frame.format === "png" ? "png" : "jpeg"};base64,${frame.png}`;
}

export function lastSnapshot(botId: string): Snapshot | null {
  return latest.get(botId) ?? null;
}

/** Every screenshot keeps the cloud computer awake and billing, so callers enable this only while it is on screen. */
export function useSnapshots(botId: string, enabled: boolean): { snapshot: Snapshot | null; error: string; refresh: () => void } {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(() => lastSnapshot(botId));
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let stopped = false;
    const shoot = async () => {
      timer.current = null;
      const { session, bots } = getState();
      const bot = bots.find((candidate) => candidate.id === botId);
      if (!session || !bot || stopped) return;
      let delay = POLL_MS;
      try {
        const frame = await computerScreenshot(session, bot, controller.signal);
        if (stopped) return;
        if (typeof frame.png !== "string" || !frame.png) throw new Error("The computer sent an empty screenshot.");
        const next = { uri: frameUri(frame), at: Date.now() };
        latest.set(botId, next);
        setSnapshot(next);
        setError("");
      } catch (cause) {
        if (stopped) return;
        setError(errorText(cause));
        delay = RETRY_MS;
      }
      if (!stopped) timer.current = setTimeout(() => void shoot(), delay);
    };
    void shoot();
    return () => {
      stopped = true;
      controller.abort();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [botId, enabled, round]);

  const refresh = useCallback(() => setRound((value) => value + 1), []);
  return { snapshot, error, refresh };
}
