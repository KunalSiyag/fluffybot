import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { completeGroupSetup, sendGroupMessage, stopGroup } from "../api";
import { Button, CircleButton, tap } from "../components/Buttons";
import { GroupAvatar } from "../components/GroupAvatar";
import { EmptyState } from "../components/List";
import { Screen } from "../components/Screen";
import { WorkingLine } from "../chat/ChatRows";
import { Composer } from "../chat/Composer";
import { renderChatItem } from "../chat/renderItem";
import { buildTranscript, type Speaker } from "../chat/transcript";
import type { ScreenProps } from "../navigation";
import { addMessage, errorText, getState, isAdmin, loadOlder, mergeGroup, openGroupChat, setOpenThread, useApp, useGroup, useLive, useSession, useThread, visibleMessages } from "../store";
import { colors, styles } from "../theme";
import type { Bot, Group } from "../types";

export function responderHint(group: Group, members: Bot[]): string {
  const responder = group.defaultResponder;
  switch (responder.kind) {
    case "everyone": return "Everyone answers, one at a time";
    case "mentions": return "Type @ to bring a bot in";
    case "member": return `${members.find((bot) => bot.id === responder.botId)?.name ?? "The lead"} answers`;
    case "auto": return "Dotbox picks who answers";
    default: return "Message the group";
  }
}

export function GroupChatScreen({ navigation, route }: ScreenProps<"GroupChat">) {
  const { groupId } = route.params;
  const session = useSession();
  const group = useGroup(groupId);
  const bots = useApp((state) => state.bots);
  const admin = useApp(isAdmin);
  const threadId = route.params.threadId ?? group?.threadId;
  const thread = useThread(threadId);
  const live = useLive(threadId);
  const insets = useSafeAreaInsets();
  const [keyboard, setKeyboard] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [settingUp, setSettingUp] = useState(false);

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboard(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  useEffect(() => {
    const current = getState().groups.find((candidate) => candidate.id === groupId);
    if (current && threadId) void openGroupChat(current, threadId);
  }, [groupId, threadId]);

  useFocusEffect(useCallback(() => {
    if (threadId) setOpenThread(groupId, threadId);
    return () => setOpenThread(null, null);
  }, [groupId, threadId]));

  const members = useMemo(
    () => (group?.memberIds ?? []).map((id) => bots.find((bot) => bot.id === id)).filter((bot): bot is Bot => Boolean(bot)),
    [group?.memberIds, bots],
  );
  const task = group?.tasks?.find((candidate) => candidate.threadId === threadId);
  const busyBotId = task ? task.busyBotId ?? null : threadId === group?.threadId ? group?.busyBotId ?? null : null;
  const speakerBot = busyBotId ? members.find((bot) => bot.id === busyBotId) : undefined;
  const liveSpeaker: Speaker | undefined = speakerBot ? { botId: speakerBot.id, name: speakerBot.name, color: speakerBot.color } : undefined;
  const items = useMemo(() => buildTranscript(visibleMessages(thread), live, liveSpeaker), [thread, live, liveSpeaker?.botId]);
  const data = useMemo(() => [...items].reverse(), [items]);

  if (!session || !group || !threadId) {
    return (
      <Screen>
        <View style={groupChatStyles.header}>
          <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
        </View>
        <EmptyState title="This group chat is gone" icon="chatbubbles-outline" />
      </Screen>
    );
  }

  const turnLive = !live.ended && live.turnId !== null;
  const working = Boolean(task?.working) || Boolean(busyBotId) || (threadId === group.threadId && group.working) || turnLive;
  const waiting = (group.queue ?? []).filter((entry) => entry.threadId === threadId && entry.state === "queued");
  const needsSetup = !group.dm && !group.setupCompletedAt && !group.setupSkippedAt;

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

  const finishSetup = async () => {
    setSettingUp(true);
    try {
      mergeGroup(await completeGroupSetup(session, group.id));
    } catch (cause) {
      setNotice(errorText(cause));
    } finally {
      setSettingUp(false);
    }
  };

  const openDetails = () => {
    tap();
    navigation.navigate("Group", { groupId });
  };

  return (
    <Screen edges={["top", "left", "right"]}>
      <View style={groupChatStyles.header}>
        <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
        <Pressable accessibilityRole="button" accessibilityLabel={`${group.name} details`} onPress={openDetails} style={({ pressed }) => [groupChatStyles.pill, pressed && { backgroundColor: colors.pressed }]}>
          <GroupAvatar group={group} bots={bots} session={session} size={32} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={groupChatStyles.pillText} numberOfLines={1}>{group.name}</Text>
            <Text style={groupChatStyles.pillSub} numberOfLines={1}>{members.map((bot) => bot.name).join(", ")}</Text>
          </View>
        </Pressable>
        <CircleButton icon="ellipsis-horizontal" accessibilityLabel="Group details" onPress={openDetails} />
      </View>
      {(!!notice || !!thread.error) && (
        <Pressable onPress={() => setNotice("")} style={groupChatStyles.banner}>
          <Text style={groupChatStyles.bannerText}>{notice || thread.error}</Text>
        </Pressable>
      )}
      {needsSetup && (
        <View style={groupChatStyles.setup}>
          <Text style={groupChatStyles.setupText}>This group chat was made on the desktop and hasn't been set up yet.</Text>
          {admin ? (
            <Button label="Start chatting" primary loading={settingUp} onPress={() => void finishSetup()} />
          ) : (
            <Text style={styles.muted}>Finish its setup in Dotbox on your computer.</Text>
          )}
        </View>
      )}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <FlatList
          inverted
          data={data}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => renderChatItem(item, session, threadId)}
          contentContainerStyle={groupChatStyles.list}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          onEndReached={() => void older()}
          onEndReachedThreshold={0.4}
          ListHeaderComponent={
            <View style={{ gap: 8 }}>
              {working && speakerBot && (
                <WorkingLine bot={speakerBot} status={live.status} startedAt={task ? undefined : group.turnStartedAt} waking={null} />
              )}
              {working && !speakerBot && <Text style={groupChatStyles.queue}>Working…</Text>}
              {waiting.map((entry) => (
                <Text key={`${entry.botId}-${entry.position}`} style={groupChatStyles.queue}>
                  {members.find((bot) => bot.id === entry.botId)?.name ?? "A bot"} is next ({entry.position} of {entry.of})
                </Text>
              ))}
            </View>
          }
          ListFooterComponent={
            thread.loading && data.length === 0 ? (
              <ActivityIndicator style={{ marginVertical: 40 }} color={colors.muted} />
            ) : loadingOlder ? (
              <ActivityIndicator style={{ marginVertical: 16 }} color={colors.muted} />
            ) : !thread.hasMore ? (
              <View style={groupChatStyles.intro}>
                <GroupAvatar group={group} bots={bots} session={session} size={76} />
                <Text style={groupChatStyles.introName}>{group.name}</Text>
                <Text style={[styles.muted, { textAlign: "center" }]}>{responderHint(group, members)}. Mention a bot with @ to bring it in, or turn on Team goal to let them work it out together.</Text>
              </View>
            ) : undefined
          }
        />
        <View style={{ paddingBottom: keyboard ? 0 : insets.bottom }}>
          <Composer
            session={session}
            placeholder={responderHint(group, members)}
            busy={working}
            members={members}
            allowGoal={!group.dm}
            onError={setNotice}
            onSend={async (text, sendId, mode) => {
              const result = await sendGroupMessage(session, group.id, { text, threadId, sendId, mode });
              if (result.message) addMessage(result.threadId ?? threadId, result.message);
              return result;
            }}
            onStop={() => stopGroup(session, group.id, threadId)}
          />
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const groupChatStyles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10 },
  pill: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.raised, borderRadius: 26, paddingVertical: 7, paddingLeft: 8, paddingRight: 16, borderWidth: 1, borderColor: "#ffffff14" },
  pillText: { color: colors.text, fontSize: 16.5, fontWeight: "500" },
  pillSub: { color: colors.muted, fontSize: 12.5 },
  banner: { marginHorizontal: 16, marginBottom: 6, padding: 12, borderRadius: 14, backgroundColor: "#3a1f22" },
  bannerText: { color: colors.text, fontSize: 14, lineHeight: 19 },
  setup: { marginHorizontal: 16, marginBottom: 8, padding: 14, borderRadius: 18, backgroundColor: colors.surface, gap: 10 },
  setupText: { color: colors.secondary, fontSize: 15, lineHeight: 21 },
  list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 14 },
  queue: { color: colors.muted, fontSize: 14, paddingHorizontal: 6 },
  intro: { alignItems: "center", gap: 8, paddingTop: 24, paddingBottom: 12, paddingHorizontal: 20 },
  introName: { color: colors.text, fontSize: 20, fontWeight: "700", marginTop: 6 },
});
