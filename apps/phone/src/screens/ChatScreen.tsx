import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { loadInstances, loadOlderMessages, randomId, sendMessage } from "../api";
import { ApprovalCard } from "../components/ApprovalCard";
import { Button } from "../components/Buttons";
import { EngineSignInCard } from "../components/EngineSignInCard";
import { MessageText } from "../components/MessageText";
import { colors, styles } from "../theme";
import type { Bot, InstanceInfo, Message, Session } from "../types";

interface ChatScreenProps {
  session: Session;
  bot: Bot;
  messages: Message[];
  hasMore: boolean;
  loading: boolean;
  error: string;
  onBack: () => void;
  onOpenComputer: () => void;
  onMessage: (message: Message) => void;
  onOlder: (messages: Message[], hasMore: boolean) => void;
  onSignedIn: () => void;
}

function hintsAtAuthentication(message: string): boolean {
  return /auth|sign[ -]?in|log[ -]?in|unavailable|api key/i.test(message);
}

export function ChatScreen({
  session,
  bot,
  messages,
  hasMore,
  loading,
  error,
  onBack,
  onOpenComputer,
  onMessage,
  onOlder,
  onSignedIn,
}: ChatScreenProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [composerError, setComposerError] = useState("");
  const [instances, setInstances] = useState<InstanceInfo[] | null>(null);
  const [instanceRevision, setInstanceRevision] = useState(0);
  const sendDraft = useRef<{ text: string; sendId: string } | null>(null);
  const list = useRef<FlatList<Message>>(null);
  const latestId = messages.length > 0 ? messages[messages.length - 1]?.id : undefined;

  useEffect(() => {
    setDraft("");
    setComposerError("");
    sendDraft.current = null;
  }, [bot.id, bot.threadId]);

  useEffect(() => {
    if (latestId) list.current?.scrollToEnd({ animated: false });
  }, [latestId]);

  useEffect(() => {
    let cancelled = false;
    setInstances(null);
    void loadInstances(session)
      .then((result) => { if (!cancelled) setInstances(result); })
      .catch(() => { if (!cancelled) setInstances(null); });
    return () => { cancelled = true; };
  }, [session, bot.id, bot.threadId, instanceRevision]);

  const loadOlder = async () => {
    const before = messages[0]?.id;
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    setComposerError("");
    try {
      const page = await loadOlderMessages(session, bot.threadId, before);
      onOlder(page.messages, page.hasMore);
    } catch (cause) {
      setComposerError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingOlder(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setComposerError("");
    if (!sendDraft.current || sendDraft.current.text !== text) {
      sendDraft.current = { text, sendId: randomId(24) };
    }
    try {
      const result = await sendMessage(session, bot.id, bot.threadId, text, sendDraft.current.sendId);
      if (result.message) onMessage(result.message);
      setDraft("");
      sendDraft.current = null;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setComposerError(message);
      if (hintsAtAuthentication(message)) setInstanceRevision((current) => current + 1);
    } finally {
      setSending(false);
    }
  };

  const instanceId = bot.modelSelection?.instanceId;
  const instance = instanceId ? instances?.find((candidate) => candidate.instanceId === instanceId) : undefined;
  const showSignIn = Boolean(
    instanceId && instances && (!instance || instance.snapshot.state !== "available" || instance.snapshot.authenticated === false),
  );

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={Platform.OS === "ios" ? 46 : 0}
    >
      <View style={styles.header}>
        <Button label="‹" accessibilityLabel="Back to bots" onPress={onBack} style={chatStyles.back} />
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>{bot.name}</Text>
          <Text style={styles.subtitle} numberOfLines={1}>{bot.busy ? "Working…" : bot.title}</Text>
        </View>
        <Button label="Computer" onPress={onOpenComputer} style={chatStyles.computerButton} />
      </View>
      {(!!error || !!composerError) && <Text style={[styles.error, chatStyles.error]}>{composerError || error}</Text>}
      <FlatList
        ref={list}
        data={messages.filter((message) => Boolean(message.text?.trim() || message.card))}
        keyExtractor={(message) => message.id}
        contentContainerStyle={chatStyles.messages}
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        ListHeaderComponent={
          hasMore ? (
            <Button label={loadingOlder ? "Loading…" : "Load older messages"} onPress={() => void loadOlder()} disabled={loadingOlder} />
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.center}>
            {loading ? <ActivityIndicator color={colors.accent} /> : <Text style={styles.muted}>Start a conversation with {bot.name}.</Text>}
          </View>
        }
        renderItem={({ item }) => (
          <View style={[chatStyles.messageRow, item.role === "user" && chatStyles.userRow]}>
            <View style={item.card?.requestId ? chatStyles.cardBubble : [chatStyles.bubble, item.role === "user" ? chatStyles.userBubble : chatStyles.botBubble]}>
              {!!item.text?.trim() && <MessageText text={item.text} />}
              {item.kind === "options" && item.card && (
                <ApprovalCard session={session} threadId={bot.threadId} message={item} onAnswered={onMessage} />
              )}
            </View>
          </View>
        )}
      />
      {showSignIn && instanceId && (
        <EngineSignInCard
          session={session}
          bot={bot}
          instance={instance ?? null}
          onSucceeded={() => {
            setInstanceRevision((current) => current + 1);
            onSignedIn();
          }}
        />
      )}
      <View style={chatStyles.composer}>
        <TextInput
          style={[styles.input, chatStyles.input]}
          value={draft}
          onChangeText={setDraft}
          placeholder={`Message ${bot.name}…`}
          placeholderTextColor={colors.muted}
          multiline
          maxLength={100_000}
          editable={!sending}
        />
        <Button
          label="↑"
          accessibilityLabel="Send message"
          primary
          onPress={() => void send()}
          disabled={!draft.trim() || sending}
          loading={sending}
          style={chatStyles.send}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const chatStyles = StyleSheet.create({
  back: { width: 42, height: 42, padding: 0 },
  computerButton: { paddingHorizontal: 12, paddingVertical: 10 },
  error: { paddingHorizontal: 16, paddingVertical: 10, backgroundColor: "#29191d" },
  messages: { flexGrow: 1, paddingHorizontal: 12, paddingVertical: 16, gap: 10 },
  messageRow: { flexDirection: "row", justifyContent: "flex-start" },
  userRow: { justifyContent: "flex-end" },
  bubble: { maxWidth: "88%", borderRadius: 16, paddingHorizontal: 13, paddingVertical: 10 },
  botBubble: { backgroundColor: colors.surface, borderBottomLeftRadius: 5 },
  userBubble: { backgroundColor: "#293e25", borderBottomRightRadius: 5 },
  cardBubble: { width: "94%" },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 9,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  input: { flex: 1, maxHeight: 140, paddingTop: 12 },
  send: { width: 48, height: 48, padding: 0 },
});
