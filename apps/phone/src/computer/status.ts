import { useCallback, useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { loadComputerStatus, isForbidden } from "../api-computer";
import { errorText, getState, useApp, useBot } from "../store";
import { computerLabel, describeComputer, type ComputerDetail, type ComputerState } from "./describe";

export interface ComputerEntry {
  detail: ComputerDetail | null;
  forbidden: boolean;
  loading: boolean;
  error: string;
  fetchedAt: number;
}

const EMPTY: ComputerEntry = { detail: null, forbidden: false, loading: false, error: "", fetchedAt: 0 };
const STARTING_POLL_MS = 5_000;
const FRESH_MS = 10_000;

const entries = new Map<string, ComputerEntry>();
const inflight = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function update(botId: string, change: (entry: ComputerEntry) => ComputerEntry) {
  const current = entries.get(botId) ?? EMPTY;
  const next = change(current);
  if (next === current) return;
  entries.set(botId, next);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function computerEntry(botId: string): ComputerEntry {
  return entries.get(botId) ?? EMPTY;
}

export function refreshComputerStatus(botId: string): Promise<void> {
  const running = inflight.get(botId);
  if (running) return running;
  const { session, bots } = getState();
  const bot = bots.find((candidate) => candidate.id === botId);
  if (!session || !bot) return Promise.resolve();
  update(botId, (entry) => ({ ...entry, loading: true }));
  const task = loadComputerStatus(session, bot)
    .then((status) => {
      update(botId, () => ({ detail: describeComputer(bot, status), forbidden: false, loading: false, error: "", fetchedAt: Date.now() }));
    })
    .catch((cause: unknown) => {
      if (isForbidden(cause)) {
        update(botId, () => ({ detail: null, forbidden: true, loading: false, error: "", fetchedAt: Date.now() }));
      } else {
        update(botId, (entry) => ({ ...entry, loading: false, error: errorText(cause), fetchedAt: Date.now() }));
      }
    })
    .finally(() => inflight.delete(botId));
  inflight.set(botId, task);
  return task;
}

export function markComputerStarting(botId: string) {
  update(botId, (entry) => (entry.detail ? { ...entry, detail: { ...entry.detail, state: "starting" } } : entry));
}

export function useComputerEntry(botId: string): ComputerEntry {
  return useSyncExternalStore(subscribe, () => computerEntry(botId));
}

export function useComputerStatus(botId: string): { state: ComputerState; label: string; refresh: () => void } {
  const entry = useComputerEntry(botId);
  const bot = useBot(botId);
  const busy = Boolean(bot?.busy);
  const hasBot = Boolean(bot);
  const announced = useApp((current) => current.computerStates[botId]);
  const state: ComputerState = entry.forbidden ? "unknown" : entry.detail?.state ?? (entry.error ? "error" : "unknown");
  const refresh = useCallback(() => void refreshComputerStatus(botId), [botId]);

  useEffect(() => {
    if (!hasBot) return;
    if (Date.now() - computerEntry(botId).fetchedAt > FRESH_MS) refresh();
  }, [botId, hasBot, busy, refresh]);

  useEffect(() => {
    if (!announced) return;
    markComputerStarting(botId);
    refresh();
  }, [announced, botId, refresh]);

  useEffect(() => {
    if (state !== "starting") return;
    const timer = setInterval(refresh, STARTING_POLL_MS);
    return () => clearInterval(timer);
  }, [state, refresh]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active" && Date.now() - computerEntry(botId).fetchedAt > FRESH_MS) refresh();
    });
    return () => subscription.remove();
  }, [botId, refresh]);

  return { state, label: computerLabel(state, busy), refresh };
}
