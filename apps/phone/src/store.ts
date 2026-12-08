import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { AppState as NativeAppState } from "react-native";
import EventSource from "react-native-sse";
import {
  ApiError,
  checkSession,
  jsonInit,
  loadAuthSession,
  loadBots,
  loadOlderMessages,
  loadThreadPage,
  normalizeServerInput,
  openThread,
  readGroup,
  pairWithCode,
  pairWithGmiKey,
  servingOrigin,
  signOutSession,
  type AuthSession,
} from "./api";
import { FluffyBotSetupError, ensureFluffyBot, type FluffyBotStep } from "./gmi-fluffybot.generated";
import { applyRuntime, EMPTY_LIVE, settleStoredText, type LiveThread } from "./live";
import { readSignOuts, recordSignOut, type SignOutLog, type SignOutReason } from "./sign-outs";
import { adoptLegacyStorage, forgetStored, PLAIN_NAMES, SECURE_NAMES, storageKey, takeStored, type KeyStore } from "./stored-keys";
import type { Bot, Group, Message, PairResponse, RealtimeFrame, Session } from "./types";

const SECURE_SESSION_KEY = storageKey(SECURE_NAMES.session);
const SECURE_GMI_KEY = storageKey(SECURE_NAMES.gmiKey);
const secureStore: KeyStore = {
  get: (key) => SecureStore.getItemAsync(key),
  set: (key, value) => SecureStore.setItemAsync(key, value),
  remove: (key) => SecureStore.deleteItemAsync(key),
};
const plainStore: KeyStore = {
  get: (key) => AsyncStorage.getItem(key),
  set: (key, value) => AsyncStorage.setItem(key, value),
  remove: (key) => AsyncStorage.removeItem(key),
};
const PREVIEW_LIMIT = 50;

export interface ThreadState {
  messages: Message[];
  hasMore: boolean;
  activeLeafId?: string;
  loading: boolean;
  error: string;
}

export interface AppState {
  restoring: boolean;
  recovering: boolean;
  /** The server stopped answering; the phone stays signed in and tries again with a growing pause. */
  reconnecting: boolean;
  session: Session | null;
  signInNotice: string;
  /** A GMI key is saved on this phone, so signing in again needs no typing. */
  hasSavedKey: boolean;
  auth: AuthSession | null;
  profile: { name: string; email: string } | null;
  bots: Bot[];
  groups: Group[];
  sections: string[];
  botsLoading: boolean;
  botsError: string;
  threads: Record<string, ThreadState>;
  live: Record<string, LiveThread>;
  computerStates: Record<string, "provisioning" | "waking">;
  connected: boolean;
}

let state: AppState = {
  restoring: true,
  recovering: false,
  reconnecting: false,
  session: null,
  signInNotice: "",
  hasSavedKey: false,
  auth: null,
  profile: null,
  bots: [],
  groups: [],
  sections: [],
  botsLoading: false,
  botsError: "",
  threads: {},
  live: {},
  computerStates: {},
  connected: false,
};

const listeners = new Set<() => void>();

function setState(update: (current: AppState) => AppState) {
  const next = update(state);
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getState(): AppState {
  return state;
}

export function useApp<T>(selector: (current: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export const EMPTY_THREAD: ThreadState = { messages: [], hasMore: false, loading: false, error: "" };

export function useThread(threadId: string | undefined): ThreadState {
  return useApp((current) => (threadId ? current.threads[threadId] : undefined) ?? EMPTY_THREAD);
}

export function useLive(threadId: string | undefined): LiveThread {
  return useApp((current) => (threadId ? current.live[threadId] : undefined) ?? EMPTY_LIVE);
}

export function useBot(botId: string | undefined): Bot | undefined {
  return useApp((current) => current.bots.find((bot) => bot.id === botId));
}

export function useGroup(groupId: string | undefined): Group | undefined {
  return useApp((current) => current.groups.find((group) => group.id === groupId));
}

export function useSession(): Session | null {
  return useApp((current) => current.session);
}

let visibleBotsMemo: { bots: Bot[]; visible: Bot[] } = { bots: [], visible: [] };

export function visibleBots(current: AppState): Bot[] {
  if (visibleBotsMemo.bots !== current.bots) {
    visibleBotsMemo = { bots: current.bots, visible: current.bots.filter((bot) => !bot.hidden) };
  }
  return visibleBotsMemo.visible;
}

export function isAdmin(current: AppState): boolean {
  return current.auth?.scopes?.includes("admin") ?? false;
}

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function requireSession(): Session {
  if (!state.session) throw new Error("You are signed out.");
  return state.session;
}

function upsert(messages: Message[], incoming: Message): Message[] {
  const index = messages.findIndex((message) => message.id === incoming.id);
  if (index < 0) return [...messages, incoming];
  const next = [...messages];
  next[index] = { ...next[index], ...incoming };
  return next;
}

function botOwnsThread(bot: Bot, threadId: string): boolean {
  return bot.threadId === threadId || bot.mainThreadId === threadId || Boolean(bot.tasks?.some((task) => task.threadId === threadId));
}

export function botForThread(threadId: string): Bot | undefined {
  return state.bots.find((bot) => botOwnsThread(bot, threadId));
}

function groupOwnsThread(group: Group, threadId: string): boolean {
  return group.threadId === threadId || Boolean(group.tasks?.some((task) => task.threadId === threadId));
}

export function groupForThread(threadId: string): Group | undefined {
  return state.groups.find((group) => groupOwnsThread(group, threadId));
}

export function visibleMessages(thread: ThreadState): Message[] {
  const { messages, activeLeafId } = thread;
  if (!activeLeafId || messages.length === 0) return messages;
  const byId = new Map(messages.map((message) => [message.id, message]));
  if (!byId.has(activeLeafId)) return messages;
  const siblings = new Map<string, number>();
  for (const message of messages) {
    if (message.parentId) siblings.set(message.parentId, (siblings.get(message.parentId) ?? 0) + 1);
  }
  if (![...siblings.values()].some((count) => count > 1)) return messages;
  const chain = new Set<string>();
  let cursor: Message | undefined = byId.get(activeLeafId);
  while (cursor && !chain.has(cursor.id)) {
    chain.add(cursor.id);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return messages.filter((message) => chain.has(message.id));
}

async function persistSession(session: Session | null, gmiKey?: string | null) {
  if (session) await SecureStore.setItemAsync(SECURE_SESSION_KEY, JSON.stringify(session));
  else await forgetStored(secureStore, SECURE_NAMES.session);
  if (gmiKey === null) await forgetStored(secureStore, SECURE_NAMES.gmiKey);
  else if (gmiKey) await SecureStore.setItemAsync(SECURE_GMI_KEY, gmiKey);
}

function parseSession(value: string | null): Session | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<Session>;
    if (typeof parsed.origin === "string" && typeof parsed.token === "string") {
      return {
        origin: parsed.origin,
        token: parsed.token,
        serverName: typeof parsed.serverName === "string" ? parsed.serverName : parsed.origin,
        sessionLabel: typeof parsed.sessionLabel === "string" ? parsed.sessionLabel : "FluffyBot phone",
        ...(parsed.signedInWith === "code" || parsed.signedInWith === "gmi-key" ? { signedInWith: parsed.signedInWith } : {}),
      };
    }
  } catch {
    return null;
  }
  return null;
}

function sessionFrom(origin: string, result: PairResponse, signedInWith: Session["signedInWith"]): Session {
  return {
    origin,
    token: result.token,
    serverName: result.environment.label || new URL(origin).host,
    sessionLabel: result.session.label,
    signedInWith,
  };
}

async function adopt(session: Session, gmiKey?: string | null) {
  await persistSession(session, gmiKey);
  setState((current) => ({
    ...current,
    session,
    signInNotice: "",
    hasSavedKey: gmiKey === undefined ? current.hasSavedKey : Boolean(gmiKey),
    bots: current.session?.origin === session.origin ? current.bots : [],
    groups: current.session?.origin === session.origin ? current.groups : [],
    threads: current.session?.origin === session.origin ? current.threads : {},
    live: {},
  }));
  void afterSignIn();
}

async function afterSignIn() {
  const session = state.session;
  if (!session) return;
  void refreshBots();
  startRealtime();
  const auth = await loadAuthSession(session).catch(() => null);
  if (!auth || state.session !== session) return;
  setState((current) => ({ ...current, auth }));
  if (auth.scopes?.includes("admin")) {
    const config = await fetch(`${session.origin}/api/config`, jsonInit(session.token))
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null) as { profile?: { name?: string; email?: string } } | null;
    if (config?.profile) {
      setState((current) => ({ ...current, profile: { name: config.profile?.name ?? "", email: config.profile?.email ?? auth.email ?? "" } }));
    }
  } else if (auth.email) {
    setState((current) => ({ ...current, profile: { name: "", email: auth.email ?? "" } }));
  }
}

export async function restoreSession() {
  try {
    await adoptLegacyStorage(secureStore, plainStore);
    let stored = parseSession(await SecureStore.getItemAsync(SECURE_SESSION_KEY));
    if (!stored) {
      const unsecured = parseSession(await takeStored(plainStore, PLAIN_NAMES.unsecuredSession));
      if (unsecured) {
        stored = unsecured;
        await persistSession(unsecured);
      }
    }
    const hasSavedKey = Boolean(await SecureStore.getItemAsync(SECURE_GMI_KEY));
    setState((current) => ({ ...current, hasSavedKey }));
    if (stored) {
      setState((current) => ({ ...current, session: stored }));
      void afterSignIn();
    }
  } finally {
    setState((current) => ({ ...current, restoring: false }));
  }
}

/** The server Expo Go loaded this app from is tried first: when it takes the key, it is this account's FluffyBot. */
async function pairAtServingOrigin(key: string): Promise<{ origin: string; result: PairResponse } | null> {
  const origin = servingOrigin();
  if (!origin) return null;
  try {
    return { origin, result: await pairWithGmiKey(origin, key) };
  } catch {
    return null;
  }
}

/**
 * One sign-in for everything: finds the FluffyBot in the key's GMI account, or starts one there, and opens it. The key
 * stays in the phone's secure store, so the app reopens the FluffyBot by itself from then on.
 */
export async function signInWithGmiKey(key: string, address?: string, onStep?: (step: FluffyBotStep) => void) {
  const trimmed = key.trim();
  if (!trimmed) throw new Error("Paste your GMI API key.");
  if (address?.trim()) {
    const origin = normalizeServerInput(address).origin;
    await adopt(sessionFrom(origin, await pairWithGmiKey(origin, trimmed), "gmi-key"), trimmed);
    return;
  }
  const served = await pairAtServingOrigin(trimmed);
  if (served) {
    await adopt(sessionFrom(served.origin, served.result, "gmi-key"), trimmed);
    return;
  }
  const { origin } = await ensureFluffyBot(trimmed, { create: true, ...(onStep ? { onStep } : {}) });
  await adopt(sessionFrom(origin, await pairWithGmiKey(origin, trimmed), "gmi-key"), trimmed);
}

export async function signInWithSavedKey(onStep?: (step: FluffyBotStep) => void) {
  const key = await SecureStore.getItemAsync(SECURE_GMI_KEY);
  if (!key) {
    setState((current) => ({ ...current, hasSavedKey: false }));
    throw new Error("Paste your GMI API key.");
  }
  await signInWithGmiKey(key, undefined, onStep);
}

export async function signInWithCode(origin: string, code: string) {
  const result = await pairWithCode(origin, code);
  await adopt(sessionFrom(origin, result, "code"));
}

let recovering: Promise<void> | null = null;

type Trouble = "no-fluffybot" | "key-refused";

/** GMI restarting or replacing a box looks like no FluffyBot or a refused key for a while, so only a run of them counts. */
const TROUBLE_REPEATS = 3;
const TROUBLE_SPAN_MS = 2 * 60_000;
let trouble: { kind: Trouble; first: number; count: number } | null = null;

function troubleOf(cause: unknown): Trouble | null {
  if (cause instanceof FluffyBotSetupError) return cause.code === "no-fluffybot" ? "no-fluffybot" : cause.code === "bad-key" ? "key-refused" : null;
  return cause instanceof ApiError && (cause.status === 401 || cause.status === 403) ? "key-refused" : null;
}

function lasting(kind: Trouble): boolean {
  const now = Date.now();
  trouble = trouble?.kind === kind ? { ...trouble, count: trouble.count + 1 } : { kind, first: now, count: 1 };
  return trouble.count >= TROUBLE_REPEATS && now - trouble.first > TROUBLE_SPAN_MS;
}

/**
 * The server stopped answering this phone. A session its server ended is opened again with the saved GMI key, which
 * also finds the deployment again when a redeploy moved it; without a key, only that server's 401 signs the phone out.
 */
export function recover(): Promise<void> {
  const session = state.session;
  if (recovering || !session) return recovering ?? Promise.resolve();
  const still = () => state.session === session;
  recovering = (async () => {
    setState((current) => ({ ...current, recovering: true }));
    try {
      const health = await checkSession(session);
      if (health === "ok" || !still()) return;
      setState((current) => ({ ...current, reconnecting: true }));
      const key = session.signedInWith === "code" ? null : await SecureStore.getItemAsync(SECURE_GMI_KEY);
      if (!key) {
        if (health === "gone") await forget("session-ended", "This phone was signed out. Sign in again to continue.", { keepKey: true });
        return;
      }
      const { origin } = await ensureFluffyBot(key);
      const moved = { ...session, origin };
      const there = origin === session.origin ? health : await checkSession(moved);
      if (there === "unreachable") return;
      const next = there === "ok" ? moved : sessionFrom(origin, await pairWithGmiKey(origin, key), "gmi-key");
      trouble = null;
      if (still()) await adopt(next, key);
    } catch (cause) {
      const kind = troubleOf(cause);
      if (!kind || !lasting(kind) || !still()) return;
      if (kind === "no-fluffybot") {
        const key = await SecureStore.getItemAsync(SECURE_GMI_KEY);
        const served = key ? await pairAtServingOrigin(key) : null;
        // Starting a FluffyBot costs money, so the person presses the button; the saved key means no typing.
        if (served) await adopt(sessionFrom(served.origin, served.result, "gmi-key"), key);
        else await forget("no-fluffybot", "Your FluffyBot is not running in your GMI account.", { keepKey: true });
      } else {
        await forget("key-refused", "Your GMI key no longer opens your FluffyBot. Sign in with a new key.");
      }
    } finally {
      setState((current) => ({ ...current, recovering: false }));
      recovering = null;
    }
  })();
  return recovering;
}

async function forget(reason: SignOutReason, notice: string, options: { keepKey?: boolean } = {}) {
  stopRealtime();
  stopResync();
  trouble = null;
  await recordSignOut(plainStore, reason).catch(() => undefined);
  await persistSession(null, options.keepKey ? undefined : null);
  setState((current) => ({
    ...current,
    session: null,
    reconnecting: false,
    signInNotice: notice,
    hasSavedKey: options.keepKey ? current.hasSavedKey : false,
    auth: null,
    profile: null,
    bots: [],
    groups: [],
    threads: {},
    live: {},
    connected: false,
  }));
}

export async function signOut() {
  const session = state.session;
  if (session) await signOutSession(session);
  await forget("signed-out", "");
}

export function loadSignOuts(): Promise<SignOutLog> {
  return readSignOuts(plainStore);
}

const RESYNC_FIRST_MS = 2_000;
const RESYNC_MAX_MS = 60_000;
let resyncTimer: ReturnType<typeof setTimeout> | null = null;
let resyncDelay = RESYNC_FIRST_MS;

function scheduleResync() {
  if (resyncTimer || !state.session) return;
  resyncTimer = setTimeout(() => {
    resyncTimer = null;
    void refreshBots();
  }, resyncDelay);
  resyncDelay = Math.min(resyncDelay * 2, RESYNC_MAX_MS);
}

function stopResync() {
  if (resyncTimer) clearTimeout(resyncTimer);
  resyncTimer = null;
  resyncDelay = RESYNC_FIRST_MS;
}

function seedThreads(bots: Array<Bot | Group>, threads: Record<string, ThreadState>): Record<string, ThreadState> {
  let next = threads;
  for (const bot of bots) {
    if (!bot.messages || next[bot.threadId]?.messages.length) continue;
    if (next === threads) next = { ...threads };
    next[bot.threadId] = { messages: bot.messages, hasMore: bot.hasMore ?? bot.messages.length >= PREVIEW_LIMIT, activeLeafId: bot.activeLeafId, loading: false, error: "" };
  }
  return next;
}

export async function refreshBots() {
  const session = state.session;
  if (!session) return;
  setState((current) => ({ ...current, botsLoading: true, botsError: "" }));
  try {
    const snapshot = await loadBots(session);
    setState((current) => ({
      ...current,
      bots: snapshot.bots,
      groups: snapshot.groups ?? [],
      sections: snapshot.sections ?? current.sections,
      threads: seedThreads([...snapshot.bots, ...(snapshot.groups ?? [])], current.threads),
      botsLoading: false,
      reconnecting: false,
    }));
    trouble = null;
    stopResync();
  } catch (cause) {
    setState((current) => ({ ...current, botsLoading: false, botsError: errorText(cause) }));
    void recover().then(scheduleResync);
  }
}

export function mergeBot(bot: Bot) {
  setState((current) => {
    const index = current.bots.findIndex((item) => item.id === bot.id);
    const previous = index >= 0 ? current.bots[index] : undefined;
    const merged: Bot = { ...previous, ...bot, messages: bot.messages ?? previous?.messages };
    const bots = [...current.bots];
    if (index >= 0) bots[index] = merged;
    else bots.push(merged);
    let threads = current.threads;
    if (bot.messages) {
      threads = {
        ...threads,
        [bot.threadId]: {
          ...(threads[bot.threadId] ?? EMPTY_THREAD),
          messages: bot.messages,
          hasMore: bot.hasMore ?? threads[bot.threadId]?.hasMore ?? false,
          activeLeafId: bot.activeLeafId ?? threads[bot.threadId]?.activeLeafId,
        },
      };
    }
    return { ...current, bots, threads };
  });
}

export function mergeGroup(group: Group) {
  setState((current) => {
    const index = current.groups.findIndex((item) => item.id === group.id);
    const previous = index >= 0 ? current.groups[index] : undefined;
    const merged: Group = { ...previous, ...group, messages: group.messages ?? previous?.messages };
    const groups = [...current.groups];
    if (index >= 0) groups[index] = merged;
    else groups.push(merged);
    let threads = current.threads;
    if (group.messages) {
      threads = {
        ...threads,
        [group.threadId]: {
          ...(threads[group.threadId] ?? EMPTY_THREAD),
          messages: group.messages,
          hasMore: group.hasMore ?? threads[group.threadId]?.hasMore ?? false,
          activeLeafId: group.activeLeafId ?? threads[group.threadId]?.activeLeafId,
        },
      };
    }
    return { ...current, groups, threads };
  });
}

export function removeGroup(groupId: string) {
  setState((current) => ({ ...current, groups: current.groups.filter((group) => group.id !== groupId) }));
}

export function removeBot(botId: string) {
  setState((current) => ({ ...current, bots: current.bots.filter((bot) => bot.id !== botId) }));
}

let openThreadId: string | null = null;
let readTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRead(ownerId: string, threadId: string) {
  if (readTimer) clearTimeout(readTimer);
  readTimer = setTimeout(() => {
    readTimer = null;
    const session = state.session;
    if (!session || openThreadId !== threadId) return;
    if (state.groups.some((group) => group.id === ownerId)) {
      void readGroup(session, ownerId);
      setState((current) => ({ ...current, groups: current.groups.map((group) => (group.id === ownerId ? { ...group, unread: false } : group)) }));
      return;
    }
    void fetch(`${session.origin}/api/bots/${encodeURIComponent(ownerId)}/read`, jsonInit(session.token, "POST", { threadId })).catch(() => undefined);
    setState((current) => ({
      ...current,
      bots: current.bots.map((bot) => (bot.id === ownerId ? { ...bot, unread: false } : bot)),
    }));
  }, 600);
}

export function setOpenThread(ownerId: string | null, threadId: string | null) {
  openThreadId = threadId;
  if (ownerId && threadId) scheduleRead(ownerId, threadId);
}

export async function openGroupChat(group: Group, threadId = group.threadId) {
  const session = requireSession();
  const seeded = state.threads[threadId];
  setState((current) => ({
    ...current,
    threads: { ...current.threads, [threadId]: { ...(seeded ?? EMPTY_THREAD), loading: true, error: "" } },
  }));
  try {
    const page = await loadThreadPage(session, threadId);
    setState((current) => ({
      ...current,
      threads: {
        ...current.threads,
        [threadId]: { messages: page.messages, hasMore: page.hasMore, activeLeafId: page.activeLeafId, loading: false, error: "" },
      },
    }));
  } catch (cause) {
    setState((current) => ({
      ...current,
      threads: { ...current.threads, [threadId]: { ...(current.threads[threadId] ?? EMPTY_THREAD), loading: false, error: errorText(cause) } },
    }));
  }
}

export async function openChat(bot: Bot, threadId = bot.threadId) {
  const session = requireSession();
  setState((current) => ({
    ...current,
    threads: { ...current.threads, [threadId]: { ...(current.threads[threadId] ?? EMPTY_THREAD), loading: true, error: "" } },
    bots: current.bots.map((item) => (item.id === bot.id ? { ...item, unread: false } : item)),
  }));
  try {
    const opened = await openThread(session, bot.id, threadId);
    const messages = opened.messages ?? [];
    setState((current) => ({
      ...current,
      bots: current.bots.map((item) => (item.id === bot.id ? { ...item, ...opened, messages, unread: false } : item)),
      threads: {
        ...current.threads,
        [threadId]: {
          messages,
          hasMore: opened.hasMore ?? messages.length >= PREVIEW_LIMIT,
          activeLeafId: opened.activeLeafId,
          loading: false,
          error: "",
        },
      },
    }));
  } catch (cause) {
    setState((current) => ({
      ...current,
      threads: { ...current.threads, [threadId]: { ...(current.threads[threadId] ?? EMPTY_THREAD), loading: false, error: errorText(cause) } },
    }));
  }
}

export async function loadOlder(threadId: string) {
  const session = requireSession();
  const thread = state.threads[threadId];
  const before = thread?.messages[0]?.id;
  if (!thread || !before) return;
  const page = await loadOlderMessages(session, threadId, before);
  setState((current) => {
    const existing = current.threads[threadId] ?? EMPTY_THREAD;
    const known = new Set(existing.messages.map((message) => message.id));
    return {
      ...current,
      threads: {
        ...current.threads,
        [threadId]: { ...existing, messages: [...page.messages.filter((message) => !known.has(message.id)), ...existing.messages], hasMore: page.hasMore },
      },
    };
  });
}

export function addMessage(threadId: string, message: Message, fresh = true) {
  setState((current) => {
    let threads = current.threads;
    const thread = threads[threadId];
    if (thread) {
      const isNew = !thread.messages.some((item) => item.id === message.id);
      const activeLeafId = fresh && isNew && (!thread.activeLeafId || message.parentId === thread.activeLeafId) ? message.id : thread.activeLeafId;
      threads = { ...threads, [threadId]: { ...thread, messages: upsert(thread.messages, message), activeLeafId } };
    }
    const bots = current.bots.map((bot) => {
      if (!botOwnsThread(bot, threadId) || bot.threadId !== threadId) return bot;
      const messages = upsert(bot.messages ?? [], message);
      return { ...bot, messages: messages.length > PREVIEW_LIMIT ? messages.slice(-PREVIEW_LIMIT) : messages };
    });
    const groups = current.groups.some((group) => group.threadId === threadId)
      ? current.groups.map((group) => {
        if (group.threadId !== threadId) return group;
        const messages = upsert(group.messages ?? [], message);
        return { ...group, messages: messages.length > PREVIEW_LIMIT ? messages.slice(-PREVIEW_LIMIT) : messages };
      })
      : current.groups;
    const live = current.live[threadId];
    const settled = live ? settleStoredText(live, message) : live;
    return {
      ...current,
      threads,
      bots,
      groups,
      live: settled && settled !== live ? { ...current.live, [threadId]: settled } : current.live,
    };
  });
  if (fresh && message.role === "bot" && openThreadId === threadId) {
    const owner = botForThread(threadId) ?? groupForThread(threadId);
    if (owner) scheduleRead(owner.id, threadId);
  }
}

function receive(frame: RealtimeFrame) {
  switch (frame.kind) {
    case "hello":
      if (!frame.resumed) {
        void refreshBots();
        if (openThreadId) {
          const bot = botForThread(openThreadId);
          const group = bot ? undefined : groupForThread(openThreadId);
          if (bot) void openChat(bot, openThreadId);
          else if (group) void openGroupChat(group, openThreadId);
        }
      }
      return;
    case "bot":
      mergeBot(frame.bot);
      return;
    case "bot.deleted":
      removeBot(frame.botId);
      return;
    case "group":
      mergeGroup(frame.group);
      return;
    case "group.deleted":
      removeGroup(frame.groupId);
      return;
    case "bots.order": {
      const order = new Map(frame.botIds.map((botId, index) => [botId, index]));
      setState((current) => ({
        ...current,
        bots: [...current.bots].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9)),
      }));
      return;
    }
    case "message":
    case "message.patch":
      addMessage(frame.threadId, frame.message, frame.kind === "message");
      return;
    case "thread":
      setState((current) => {
        const thread = current.threads[frame.threadId];
        if (!thread) return current;
        return { ...current, threads: { ...current.threads, [frame.threadId]: { ...thread, activeLeafId: frame.activeLeafId } } };
      });
      return;
    case "runtime": {
      const event = frame.event;
      if (!event?.threadId) return;
      setState((current) => {
        const live = current.live[event.threadId] ?? EMPTY_LIVE;
        const next = applyRuntime(live, event);
        return next === live ? current : { ...current, live: { ...current.live, [event.threadId]: next } };
      });
      return;
    }
    case "computer":
      setState((current) => ({ ...current, computerStates: { ...current.computerStates, [frame.botId]: frame.state } }));
      return;
    default:
      return;
  }
}

let events: EventSource | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 1000;
let cursor = "";
let realtimeOrigin = "";
let appStateSubscription: { remove(): void } | null = null;

function connectRealtime() {
  const session = state.session;
  if (!session) return;
  events?.close();
  realtimeOrigin = session.origin;
  const headers: Record<string, string> = { authorization: `Bearer ${session.token}` };
  if (cursor) headers["Last-Event-ID"] = cursor;
  const source = new EventSource(`${session.origin}/api/events?screens=off`, { headers, pollingInterval: 0 });
  events = source;
  source.addEventListener("open", () => {
    retryDelay = 1000;
    setState((current) => ({ ...current, connected: true }));
  });
  source.addEventListener("message", (event) => {
    if (event.lastEventId) cursor = event.lastEventId;
    if (!event.data) return;
    let frame: RealtimeFrame;
    try {
      frame = JSON.parse(event.data) as RealtimeFrame;
    } catch {
      return;
    }
    if (!frame || typeof frame.kind !== "string") return;
    if (frame.kind === "hello") cursor = frame.cursor;
    receive(frame);
  });
  const dropped = (event: { type: string; xhrStatus?: number }) => {
    if (events !== source) return;
    source.close();
    events = null;
    setState((current) => ({ ...current, connected: false }));
    if (event.type === "error" && (event.xhrStatus === 401 || event.xhrStatus === 403)) {
      void recover().then(() => {
        if (!events) scheduleReconnect();
      });
      return;
    }
    scheduleReconnect();
  };
  source.addEventListener("error", dropped);
  source.addEventListener("close", dropped);
}

function scheduleReconnect() {
  if (retryTimer || !state.session) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connectRealtime();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 30_000);
}

function startRealtime() {
  if (state.session?.origin !== realtimeOrigin) cursor = "";
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryDelay = 1000;
  connectRealtime();
  appStateSubscription ??= NativeAppState.addEventListener("change", (status) => {
    if (status !== "active" || !state.session) return;
    if (!events) {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      retryDelay = 1000;
      connectRealtime();
    }
  });
}

function stopRealtime() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  events?.close();
  events = null;
  cursor = "";
}
