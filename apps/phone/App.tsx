import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { loadBots, openThread } from "./src/api";
import { BotDetailScreen } from "./src/screens/BotDetailScreen";
import { BotsScreen } from "./src/screens/BotsScreen";
import { ChatScreen } from "./src/screens/ChatScreen";
import { ComputerScreen } from "./src/screens/ComputerScreen";
import { ConnectScreen } from "./src/screens/ConnectScreen";
import { FilesScreen } from "./src/screens/FilesScreen";
import { colors, styles } from "./src/theme";
import { SESSION_STORAGE_KEY, type Bot, type Message, type RealtimeFrame, type Session } from "./src/types";
import { useRealtime } from "./src/useRealtime";

type Screen = "connect" | "bots" | "chat" | "detail" | "computer" | "files";
interface Selection { botId: string; threadId: string }

function upsertMessage(messages: Message[], incoming: Message): Message[] {
  const index = messages.findIndex((message) => message.id === incoming.id);
  if (index < 0) return [...messages, incoming];
  const next = [...messages];
  next[index] = { ...next[index], ...incoming };
  return next;
}

function validStoredSession(value: string): Session | null {
  try {
    const parsed = JSON.parse(value) as Partial<Session>;
    if (
      typeof parsed.origin === "string" &&
      typeof parsed.token === "string" &&
      typeof parsed.serverName === "string" &&
      typeof parsed.sessionLabel === "string"
    ) return parsed as Session;
  } catch {
    return null;
  }
  return null;
}

export default function App() {
  const [restoring, setRestoring] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [screen, setScreen] = useState<Screen>("connect");
  const [bots, setBots] = useState<Bot[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingBots, setLoadingBots] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [error, setError] = useState("");
  const selectionRef = useRef<Selection | null>(null);
  const openSequence = useRef(0);
  selectionRef.current = selection;

  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(SESSION_STORAGE_KEY)
      .then((stored) => {
        if (cancelled) return;
        const restored = stored ? validStoredSession(stored) : null;
        if (restored) {
          setSession(restored);
          setScreen("bots");
        } else if (stored) {
          void AsyncStorage.removeItem(SESSION_STORAGE_KEY);
        }
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => { if (!cancelled) setRestoring(false); });
    return () => { cancelled = true; };
  }, []);

  const refreshBots = useCallback(async () => {
    if (!session) return;
    setLoadingBots(true);
    setError("");
    try {
      setBots(await loadBots(session));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingBots(false);
    }
  }, [session]);

  useEffect(() => {
    if (session) void refreshBots();
    else setBots([]);
  }, [session, refreshBots]);

  const receiveFrame = useCallback((frame: RealtimeFrame) => {
    if (frame.kind === "bot") {
      setBots((current) => {
        const index = current.findIndex((bot) => bot.id === frame.bot.id);
        if (index < 0) return [...current, frame.bot];
        const next = [...current];
        const previous = next[index]!;
        next[index] = { ...previous, ...frame.bot, messages: frame.bot.messages ?? previous.messages };
        return next;
      });
      return;
    }
    if (frame.kind === "bot.deleted") {
      setBots((current) => current.filter((bot) => bot.id !== frame.botId));
      if (selectionRef.current?.botId === frame.botId) {
        openSequence.current += 1;
        setSelection(null);
        setMessages([]);
        setScreen("bots");
      }
      return;
    }
    if (frame.kind !== "message" && frame.kind !== "message.patch") return;
    const open = selectionRef.current;
    if (open?.threadId === frame.threadId) {
      setMessages((current) => upsertMessage(current, frame.message));
    }
    setBots((current) => current.map((bot) => {
      if (bot.threadId !== frame.threadId && !bot.tasks?.some((task) => task.threadId === frame.threadId)) return bot;
      return {
        ...bot,
        messages: upsertMessage(bot.messages ?? [], frame.message),
        unread: open?.botId === bot.id ? false : frame.kind === "message" ? true : bot.unread,
      };
    }));
  }, []);

  const connected = useRealtime(session && screen !== "connect" ? session : null, receiveFrame, () => void refreshBots());

  const connect = (nextSession: Session) => {
    setError("");
    void AsyncStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(nextSession)).catch((cause: unknown) => {
      setError(cause instanceof Error ? `Could not save this sign-in: ${cause.message}` : String(cause));
    });
    setSession(nextSession);
    setSelection(null);
    setScreen("bots");
  };

  const signOut = async () => {
    openSequence.current += 1;
    try {
      await AsyncStorage.removeItem(SESSION_STORAGE_KEY);
    } finally {
      setSession(null);
      setBots([]);
      setMessages([]);
      setSelection(null);
      setError("");
      setScreen("connect");
    }
  };

  const selectBot = async (bot: Bot) => {
    const sequence = openSequence.current + 1;
    openSequence.current = sequence;
    const nextSelection = { botId: bot.id, threadId: bot.threadId };
    setSelection(nextSelection);
    setMessages([]);
    setHasMore(false);
    setError("");
    setLoadingMessages(true);
    setScreen("chat");
    setBots((current) => current.map((item) => item.id === bot.id ? { ...item, unread: false } : item));
    try {
      const page = await openThread(session as Session, bot.id, bot.threadId);
      if (openSequence.current !== sequence) return;
      setMessages(page);
      setHasMore(page.length >= 50);
    } catch (cause) {
      if (openSequence.current === sequence) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (openSequence.current === sequence) setLoadingMessages(false);
    }
  };

  const openFiles = (bot: Bot) => {
    openSequence.current += 1;
    setSelection({ botId: bot.id, threadId: bot.threadId });
    setMessages(bot.messages ?? []);
    setHasMore((bot.messages?.length ?? 0) >= 50);
    setError("");
    setScreen("files");
  };

  const addOlderMessages = (older: Message[], more: boolean) => {
    setMessages((current) => {
      const existing = new Set(current.map((message) => message.id));
      return [...older.filter((message) => !existing.has(message.id)), ...current];
    });
    setHasMore(more);
  };

  const selectedBot = selection ? bots.find((bot) => bot.id === selection.botId) : undefined;
  const currentBot = selectedBot
    ? { ...selectedBot, threadId: selection?.threadId ?? selectedBot.threadId }
    : undefined;

  let content: React.ReactNode;
  if (restoring) {
    content = (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.muted, appStyles.loadingText]}>Opening Dotbox…</Text>
      </View>
    );
  } else if (!session || screen === "connect") {
    content = <ConnectScreen onConnect={connect} />;
  } else if (screen === "computer" && currentBot) {
    content = <ComputerScreen session={session} bot={currentBot} onBack={() => setScreen("detail")} />;
  } else if (screen === "files" && currentBot) {
    content = (
      <FilesScreen
        session={session}
        bot={currentBot}
        messages={messages}
        hasMore={hasMore}
        onBack={() => { setScreen("detail"); setError(""); }}
        onOlder={addOlderMessages}
      />
    );
  } else if (screen === "detail" && currentBot) {
    content = (
      <BotDetailScreen
        session={session}
        bot={currentBot}
        onBack={() => setScreen("chat")}
        onFiles={() => openFiles(currentBot)}
        onComputer={() => setScreen("computer")}
        onRenamed={(updated) => setBots((current) => current.map((bot) => bot.id === updated.id ? { ...bot, ...updated } : bot))}
      />
    );
  } else if (screen === "chat" && currentBot) {
    content = (
      <ChatScreen
        session={session}
        bot={currentBot}
        messages={messages}
        hasMore={hasMore}
        loading={loadingMessages}
        error={error}
        onBack={() => { openSequence.current += 1; setSelection(null); setScreen("bots"); setError(""); }}
        onOpenDetails={() => setScreen("detail")}
        onMessage={(message) => {
          setMessages((current) => upsertMessage(current, message));
          setBots((current) => current.map((bot) => bot.id === currentBot.id
            ? { ...bot, messages: upsertMessage(bot.messages ?? [], message), unread: false }
            : bot));
        }}
        onSignedIn={() => void refreshBots()}
        onOlder={addOlderMessages}
      />
    );
  } else {
    content = (
      <BotsScreen
        session={session}
        bots={bots}
        loading={loadingBots}
        connected={connected}
        error={error}
        onRefresh={() => void refreshBots()}
        onSelect={(bot) => void selectBot(bot)}
        onCreated={(bot) => {
          setBots((current) => [...current.filter((item) => item.id !== bot.id), bot]);
          void selectBot(bot);
        }}
        onSignOut={() => void signOut()}
      />
    );
  }

  return (
    <SafeAreaView style={[appStyles.safeArea, Platform.OS === "android" && { paddingTop: StatusBar.currentHeight }]}>
      <StatusBar barStyle="light-content" />
      {content}
    </SafeAreaView>
  );
}

const appStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  loadingText: { marginTop: 14 },
});
