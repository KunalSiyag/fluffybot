import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { loadInstances } from "../api";
import { ApprovalCard } from "../components/ApprovalCard";
import { BotAvatar } from "../components/Avatar";
import { CircleButton, tap } from "../components/Buttons";
import { EngineSignInCard } from "../components/EngineSignInCard";
import { EmptyState } from "../components/List";
import { Screen } from "../components/Screen";
import { BotBubble, DividerRow, NoticeRow, StreamingBubble, ThoughtRow, UserBubble, WorkGroup, WorkingLine } from "../chat/ChatRows";
import { Composer } from "../chat/Composer";
import { buildTranscript, type ChatItem } from "../chat/transcript";
import type { ScreenProps } from "../navigation";
import { errorText, getState, loadOlder, openChat, refreshBots, setOpenThread, useApp, useBot, useLive, useSession, useThread, visibleMessages } from "../store";
import { colors, styles } from "../theme";
import type { InstanceInfo, Session } from "../types";

function renderItem(item: ChatItem, session: Session, threadId: string) {
  switch (item.kind) {
    case "user":
      return <UserBubble session={session} text={item.text} attached={item.attached} />;
    case "bot":
      return <BotBubble session={session} message={item.message} />;
    case "card":
      return <ApprovalCard session={session} threadId={threadId} message={item.message} />;
    case "work":
      return <WorkGroup steps={item.steps} running={item.running} durationMs={item.durationMs} />;
    case "notice":
      return <NoticeRow tone={item.tone} text={item.text} />;
    case "thought":
      return <ThoughtRow thought={item.thought} thinking={item.thinking} />;
    case "streaming":
      return <StreamingBubble text={item.text} />;
    case "divider":
      return <DividerRow text={item.text} />;
  }
}

export function ChatScreen({ navigation, route }: ScreenProps<"Chat">) {
  const { botId } = route.params;
  const session = useSession();
  const bot = useBot(botId);
  const threadId = route.params.threadId ?? bot?.threadId;
  const thread = useThread(threadId);
  const live = useLive(threadId);
  const waking = useApp((state) => state.computerStates[botId]);
  const insets = useSafeAreaInsets();
  const [keyboard, setKeyboard] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [instances, setInstances] = useState<InstanceInfo[] | null>(null);
  const [instanceRevision, setInstanceRevision] = useState(0);

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboard(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  useEffect(() => {
    const current = getState().bots.find((candidate) => candidate.id === botId);
    if (current && threadId) void openChat(current, threadId);
  }, [botId, threadId]);

  useFocusEffect(useCallback(() => {
    if (threadId) setOpenThread(botId, threadId);
    return () => setOpenThread(null, null);
  }, [botId, threadId]));

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    void loadInstances(session)
      .then((result) => { if (!cancelled) setInstances(result); })
      .catch(() => { if (!cancelled) setInstances(null); });
    return () => { cancelled = true; };
  }, [session, botId, instanceRevision]);

  const items = useMemo(() => buildTranscript(visibleMessages(thread), live), [thread, live]);
  const data = useMemo(() => [...items].reverse(), [items]);

  if (!session || !bot || !threadId) {
    return (
      <Screen>
        <View style={chatStyles.header}>
          <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
        </View>
        <EmptyState title="This bot is no longer here" icon="cloud-offline-outline" />
      </Screen>
    );
  }

  const task = bot.tasks?.find((candidate) => candidate.threadId === threadId);
  const busy = task ? Boolean(task.busy) : Boolean(bot.busy);
  const activity = task?.activity ?? bot.activity;
  const turnLive = !live.ended && live.turnId !== null;
  const working = (busy && activity !== "waiting-on-you") || turnLive;
  const instanceId = bot.modelSelection?.instanceId;
  const instance = instanceId ? instances?.find((candidate) => candidate.instanceId === instanceId) : undefined;
  const needsSignIn = Boolean(instanceId && instances && (!instance || instance.snapshot.state !== "available" || instance.snapshot.authenticated === false));
  const wakingText = waking === "provisioning" ? "Setting up its computer" : waking === "waking" ? "Waking its computer" : null;

  const older = async () => {
    if (!thread.hasMore || loadingOlder) return;
    setLoadingOlder(true);
    try {
      await loadOlder(threadId);
    } catch (cause) {
      setNotice(errorText(cause));
    } finally {
      setLoadingOlder(false);
    }
  };

  const openBot = () => {
    tap();
    navigation.navigate("Bot", { botId });
  };

  return (
    <Screen edges={["top", "left", "right"]}>
      <View style={chatStyles.header}>
        <CircleButton icon="chevron-back" accessibilityLabel="Back to bots" onPress={() => navigation.goBack()} />
        <Pressable accessibilityRole="button" accessibilityLabel={`${bot.name} details`} onPress={openBot} style={({ pressed }) => [chatStyles.pill, pressed && { backgroundColor: colors.pressed }]}>
          <BotAvatar bot={bot} session={session} size={30} />
          <Text style={chatStyles.pillText} numberOfLines={1}>{bot.title ? `${bot.name} · ${bot.title}` : bot.name}</Text>
        </Pressable>
        <CircleButton icon="ellipsis-horizontal" accessibilityLabel="More" onPress={openBot} />
      </View>
      {(!!notice || !!thread.error) && (
        <Pressable onPress={() => setNotice("")} style={chatStyles.banner}>
          <Text style={chatStyles.bannerText}>{notice || thread.error}</Text>
        </Pressable>
      )}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <FlatList
          inverted
          data={data}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => renderItem(item, session, threadId)}
          contentContainerStyle={chatStyles.list}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          onEndReached={() => void older()}
          onEndReachedThreshold={0.4}
          ListHeaderComponent={
            <View style={chatStyles.tail}>
              {working && <WorkingLine bot={bot} status={live.status} startedAt={task?.turnStartedAt} waking={wakingText} />}
              {needsSignIn && instanceId && (
                <EngineSignInCard
                  session={session}
                  bot={bot}
                  instance={instance ?? null}
                  onSucceeded={() => {
                    setInstanceRevision((current) => current + 1);
                    void refreshBots();
                  }}
                />
              )}
            </View>
          }
          ListFooterComponent={
            thread.loading && data.length === 0 ? (
              <ActivityIndicator style={{ marginVertical: 40 }} color={colors.muted} />
            ) : loadingOlder ? (
              <ActivityIndicator style={{ marginVertical: 16 }} color={colors.muted} />
            ) : !thread.hasMore ? (
              <View style={chatStyles.intro}>
                <BotAvatar bot={bot} session={session} size={72} />
                <Text style={chatStyles.introName}>{bot.name}</Text>
                {!!bot.title && <Text style={styles.muted}>{bot.title}</Text>}
              </View>
            ) : undefined
          }
        />
        <View style={{ paddingBottom: keyboard ? 0 : insets.bottom }}>
          <Composer session={session} bot={bot} threadId={threadId} busy={working} turnId={live.turnId} onError={setNotice} />
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const chatStyles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10 },
  pill: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.raised, borderRadius: 26, paddingVertical: 9, paddingLeft: 10, paddingRight: 16, borderWidth: 1, borderColor: "#ffffff14" },
  pillText: { flex: 1, color: colors.text, fontSize: 17, fontWeight: "500" },
  banner: { marginHorizontal: 16, marginBottom: 6, padding: 12, borderRadius: 14, backgroundColor: "#3a1f22" },
  bannerText: { color: colors.text, fontSize: 14, lineHeight: 19 },
  list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 14 },
  tail: { gap: 10 },
  intro: { alignItems: "center", gap: 6, paddingTop: 24, paddingBottom: 12 },
  introName: { color: colors.text, fontSize: 20, fontWeight: "700", marginTop: 6 },
});
