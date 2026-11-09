import { memo, useMemo, useState } from "react";
import { ActionSheetIOS, Alert, FlatList, Platform, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { deleteBot, deleteGroup, patchBot } from "../api";
import { BotAvatar, InitialAvatar } from "../components/Avatar";
import { CircleButton, tap } from "../components/Buttons";
import { GroupAvatar } from "../components/GroupAvatar";
import { Icon } from "../components/Icon";
import { EmptyState } from "../components/List";
import { Screen, useLandscape } from "../components/Screen";
import { splitAttachedTags } from "../markdown/parse";
import type { ScreenProps } from "../navigation";
import { errorText, getState, isAdmin, mergeBot, refreshBots, removeBot, removeGroup, requireSession, useApp } from "../store";
import { colors } from "../theme";
import { formatInboxTime, messageTime } from "../time";
import type { Bot, Group, Message, Session } from "../types";

type Entry = { kind: "bot"; id: string; bot: Bot; at: number } | { kind: "group"; id: string; group: Group; at: number };

function latest(messages: Message[] | undefined): Message | undefined {
  const list = messages ?? [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]!;
    if (message.kind === "text" && (message.text?.trim() || message.attachments?.length)) return message;
    if (message.kind === "options" && message.card) return message;
  }
  return undefined;
}

function preview(message: Message | undefined, empty: string): string {
  if (!message) return empty;
  if (message.kind === "options") return message.card?.title ?? "Waiting for you";
  const { text, attached } = splitAttachedTags(message.text ?? "");
  const plain = text.replace(/```[\s\S]*?(```|$)/g, " code ").replace(/[*_~`#>|]/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  const body = plain || (attached.length || message.attachments?.length ? "Attachment" : "");
  if (message.role === "user") return `You: ${body}`;
  return message.from ? `${message.from.name}: ${body}` : body;
}

function activityAt(messages: Message[] | undefined, fallback: number): number {
  return Math.max(messageTime(latest(messages)?.at), fallback);
}

function chief(bots: Bot[]): Bot | null {
  const visible = bots.filter((bot) => !bot.hidden && !bot.sidebarHidden);
  return visible.find((bot) => bot.chiefOfStaff && !bot.section) ?? null;
}

const BotRow = memo(function BotRow({ bot, session, onOpen, onMore }: { bot: Bot; session: Session; onOpen: (bot: Bot) => void; onMore: (bot: Bot) => void }) {
  const message = latest(bot.messages);
  const waiting = bot.activity === "waiting-on-you";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bot.name}${bot.unread ? ", unread" : ""}`}
      accessibilityHint="Touch and hold for more"
      onPress={() => onOpen(bot)}
      onLongPress={() => onMore(bot)}
      style={({ pressed }) => [inboxStyles.row, pressed && { backgroundColor: colors.surface }]}
    >
      <BotAvatar bot={bot} session={session} size={54} />
      <View style={inboxStyles.rowText}>
        <View style={inboxStyles.rowTop}>
          {bot.pinned && <Icon name="pin" size={13} color={colors.muted} />}
          <Text style={inboxStyles.name} numberOfLines={1}>{bot.title ? `${bot.name} · ${bot.title}` : bot.name}</Text>
          <Text style={[inboxStyles.time, bot.unread && { color: colors.text }]}>{formatInboxTime(message?.at ?? bot.createdAt)}</Text>
        </View>
        <View style={inboxStyles.rowBottom}>
          {bot.busy && !waiting ? (
            <Text style={[inboxStyles.preview, { color: colors.accent }]} numberOfLines={1}>Working…</Text>
          ) : waiting ? (
            <Text style={[inboxStyles.preview, { color: colors.warning }]} numberOfLines={1}>Waiting for you</Text>
          ) : (
            <Text style={[inboxStyles.preview, bot.unread && { color: colors.secondary }]} numberOfLines={1}>{preview(message, "Say hello")}</Text>
          )}
          {bot.unread && <View style={inboxStyles.dot} />}
        </View>
      </View>
    </Pressable>
  );
});

const GroupRow = memo(function GroupRow({ group, bots, session, onOpen, onMore }: { group: Group; bots: Bot[]; session: Session; onOpen: (group: Group) => void; onMore: (group: Group) => void }) {
  const message = latest(group.messages);
  const speaker = group.busyBotId ? bots.find((bot) => bot.id === group.busyBotId) : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${group.name}, group chat${group.unread ? ", unread" : ""}`}
      onPress={() => onOpen(group)}
      onLongPress={() => onMore(group)}
      style={({ pressed }) => [inboxStyles.row, pressed && { backgroundColor: colors.surface }]}
    >
      <GroupAvatar group={group} bots={bots} session={session} size={54} />
      <View style={inboxStyles.rowText}>
        <View style={inboxStyles.rowTop}>
          <Text style={inboxStyles.name} numberOfLines={1}>{group.name}</Text>
          <Text style={[inboxStyles.time, group.unread && { color: colors.text }]}>{formatInboxTime(message?.at ?? group.createdAt)}</Text>
        </View>
        <View style={inboxStyles.rowBottom}>
          {group.working ? (
            <Text style={[inboxStyles.preview, { color: colors.accent }]} numberOfLines={1}>{speaker ? `${speaker.name} is answering…` : "Working…"}</Text>
          ) : (
            <Text style={[inboxStyles.preview, group.unread && { color: colors.secondary }]} numberOfLines={1}>{preview(message, `${group.memberIds.length} bots`)}</Text>
          )}
          {group.unread && <View style={inboxStyles.dot} />}
        </View>
      </View>
    </Pressable>
  );
});

function sheet(title: string, actions: Array<{ label: string; run: () => void; destructive?: boolean }>) {
  if (Platform.OS === "ios") {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: [...actions.map((action) => action.label), "Cancel"],
        cancelButtonIndex: actions.length,
        destructiveButtonIndex: actions.findIndex((action) => action.destructive),
      },
      (index) => actions[index]?.run(),
    );
  } else {
    Alert.alert(title, undefined, [
      ...actions.map((action) => ({ text: action.label, onPress: action.run, style: action.destructive ? ("destructive" as const) : ("default" as const) })),
      { text: "Cancel", style: "cancel" as const },
    ]);
  }
}

export function InboxScreen({ navigation }: ScreenProps<"Inbox">) {
  const session = useApp((state) => state.session);
  const bots = useApp((state) => state.bots);
  const groups = useApp((state) => state.groups);
  const loading = useApp((state) => state.botsLoading);
  const error = useApp((state) => state.botsError);
  const connected = useApp((state) => state.connected);
  const profile = useApp((state) => state.profile);
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const landscape = useLandscape();

  const primary = useMemo(() => chief(bots), [bots]);
  const entries = useMemo(() => {
    const query = search.trim().toLowerCase();
    const botEntries: Entry[] = bots
      .filter((bot) => !bot.hidden && (query ? `${bot.name} ${bot.title}`.toLowerCase().includes(query) : !bot.sidebarHidden && bot.id !== primary?.id))
      .map((bot) => ({ kind: "bot", id: bot.id, bot, at: activityAt(bot.messages, Math.max(bot.createdAt ?? 0, ...(bot.tasks ?? []).map((task) => task.updatedAt ?? 0))) }));
    const groupEntries: Entry[] = groups
      .filter((group) => !group.dm && (!query || group.name.toLowerCase().includes(query)))
      .map((group) => ({ kind: "group", id: group.id, group, at: activityAt(group.messages, group.createdAt) }));
    const pinned = (entry: Entry) => Number(entry.kind === "bot" && Boolean(entry.bot.pinned));
    return [...botEntries, ...groupEntries].sort((a, b) => pinned(b) - pinned(a) || b.at - a.at);
  }, [bots, groups, search, primary?.id]);

  if (!session) return null;

  const openBot = (bot: Bot) => {
    tap();
    navigation.navigate("Chat", { botId: bot.id });
  };

  const openGroup = (group: Group) => {
    tap();
    navigation.navigate("GroupChat", { groupId: group.id });
  };

  const confirmDeleteBot = (bot: Bot) => {
    Alert.alert(`Delete ${bot.name}?`, "Its chats, routines and files go with it. This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void deleteBot(requireSession(), bot.id)
            .then(() => removeBot(bot.id))
            .catch((cause: unknown) => Alert.alert(`Couldn't delete ${bot.name}`, errorText(cause)));
        },
      },
    ]);
  };

  const botMore = (bot: Bot) => {
    tap();
    const admin = isAdmin(getState());
    const actions: Array<{ label: string; run: () => void; destructive?: boolean }> = [
      { label: "Open", run: () => openBot(bot) },
      { label: "Bot details", run: () => navigation.navigate("Bot", { botId: bot.id }) },
      {
        label: bot.pinned ? "Unpin" : "Pin to top",
        run: () => void patchBot(requireSession(), bot.id, { pinned: !bot.pinned }).then(mergeBot).catch((cause: unknown) => Alert.alert("Couldn't pin", errorText(cause))),
      },
    ];
    if (bot.defaultBot) {
      actions.push({
        label: `Hide ${bot.name}`,
        run: () => void patchBot(requireSession(), bot.id, { sidebarHidden: true }).then(mergeBot).catch((cause: unknown) => Alert.alert(`Couldn't hide ${bot.name}`, errorText(cause))),
      });
    } else if (admin) {
      actions.push({ label: "Delete bot", destructive: true, run: () => confirmDeleteBot(bot) });
    }
    sheet(bot.name, actions);
  };

  const groupMore = (group: Group) => {
    tap();
    const actions: Array<{ label: string; run: () => void; destructive?: boolean }> = [
      { label: "Open", run: () => openGroup(group) },
      { label: "Group details", run: () => navigation.navigate("Group", { groupId: group.id }) },
    ];
    if (isAdmin(getState())) {
      actions.push({
        label: "Delete group chat",
        destructive: true,
        run: () => Alert.alert(`Delete ${group.name}?`, "The group chat and its history are deleted. The bots stay.", [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => void deleteGroup(requireSession(), group.id).then(() => removeGroup(group.id)).catch((cause: unknown) => Alert.alert("Couldn't delete the group chat", errorText(cause))),
          },
        ]),
      });
    }
    sheet(group.name, actions);
  };

  const create = () => {
    sheet("Create", [
      { label: "New bot", run: () => navigation.navigate("NewBot") },
      { label: "New group chat", run: () => navigation.navigate("NewGroup") },
    ]);
  };

  const header = !search && primary ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${primary.name}, your Chief of Staff`}
      onPress={() => openBot(primary)}
      onLongPress={() => botMore(primary)}
      style={[inboxStyles.hero, landscape && inboxStyles.heroCompact]}
    >
      <View>
        <BotAvatar bot={primary} session={session} size={landscape ? 72 : 116} />
        <View style={inboxStyles.badge}>
          <Icon name="star" size={13} color="#ffffff" />
        </View>
        {primary.unread && <View style={inboxStyles.heroDot} />}
      </View>
      <Text style={inboxStyles.heroName} numberOfLines={1}>{primary.name}</Text>
      {primary.busy && <Text style={inboxStyles.heroStatus}>Working…</Text>}
    </Pressable>
  ) : undefined;

  return (
    <Screen edges={["top", "left", "right"]}>
      <View style={inboxStyles.topBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Account" onPress={() => { tap(); navigation.navigate("Account"); }}>
          <InitialAvatar name={profile?.name || session.serverName} size={50} />
        </Pressable>
        {!connected && bots.length > 0 && <Text style={inboxStyles.offline}>Reconnecting…</Text>}
        <CircleButton icon="add" iconSize={30} accessibilityLabel="New bot or group chat" onPress={create} />
      </View>
      {!!error && bots.length === 0 && <Text style={inboxStyles.error}>{error}</Text>}
      <FlatList
        data={entries}
        keyExtractor={(entry) => `${entry.kind}:${entry.id}`}
        renderItem={({ item }) =>
          item.kind === "bot"
            ? <BotRow bot={item.bot} session={session} onOpen={openBot} onMore={botMore} />
            : <GroupRow group={item.group} bots={bots} session={session} onOpen={openGroup} onMore={groupMore} />}
        ListHeaderComponent={header}
        ListEmptyComponent={
          loading ? undefined : search ? (
            <EmptyState title="Nothing matches" body="Try another name." icon="search-outline" />
          ) : primary ? undefined : (
            <EmptyState title="No bots yet" body="Tap + to make your first bot or a group chat." icon="sparkles-outline" />
          )
        }
        contentContainerStyle={{ paddingBottom: 110 + insets.bottom }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={loading && bots.length > 0} onRefresh={() => void refreshBots()} tintColor={colors.muted} />}
      />
      <View style={[inboxStyles.dock, { bottom: Math.max(insets.bottom, 12) }]}>
        <CircleButton icon="apps-outline" accessibilityLabel="Connected apps" size={58} onPress={() => navigation.navigate("Apps")} />
        <View style={inboxStyles.search}>
          <Icon name="search" size={22} color={colors.muted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search"
            placeholderTextColor={colors.muted}
            style={inboxStyles.searchInput}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
        </View>
      </View>
    </Screen>
  );
}

const inboxStyles = StyleSheet.create({
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 6, paddingBottom: 6 },
  offline: { color: colors.muted, fontSize: 13 },
  error: { color: colors.danger, fontSize: 14, marginHorizontal: 20, marginBottom: 8 },
  hero: { alignItems: "center", paddingTop: 18, paddingBottom: 28, gap: 12 },
  heroCompact: { paddingTop: 4, paddingBottom: 14, gap: 8 },
  badge: { position: "absolute", right: 0, bottom: 6, width: 28, height: 28, borderRadius: 14, backgroundColor: "#f39c12", alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: colors.background },
  heroDot: { position: "absolute", right: 6, top: 6, width: 14, height: 14, borderRadius: 7, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.background },
  heroName: { color: colors.text, fontSize: 17, fontWeight: "500" },
  heroStatus: { color: colors.accent, fontSize: 13, marginTop: -6 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 22, paddingVertical: 12 },
  rowText: { flex: 1, minWidth: 0, gap: 4 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flex: 1, color: colors.text, fontSize: 19, fontWeight: "500" },
  time: { color: colors.muted, fontSize: 14 },
  rowBottom: { flexDirection: "row", alignItems: "center", gap: 10 },
  preview: { flex: 1, color: colors.muted, fontSize: 16.5, lineHeight: 22 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  dock: { position: "absolute", left: 20, right: 20, flexDirection: "row", alignItems: "center", gap: 12 },
  search: { flex: 1, height: 58, borderRadius: 29, backgroundColor: "#2b2b2bf2", borderWidth: 1, borderColor: "#ffffff1a", flexDirection: "row", alignItems: "center", paddingHorizontal: 18, gap: 10 },
  searchInput: { flex: 1, color: colors.text, fontSize: 18, paddingVertical: 12 },
});
