import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** iOS reports "inactive" for the app switcher and Control Centre; only "background" means the person left. */
export function useAppForeground(): boolean {
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => setForeground(next !== "background"));
    return () => subscription.remove();
  }, []);
  return foreground;
}

export function useElapsedSeconds(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, Math.round((now - since) / 1000));
}
