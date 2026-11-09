import { memo, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BotAvatar, InitialAvatar } from "../components/Avatar";
import { CircleButton, tap } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { EmptyState } from "../components/List";
import { Screen } from "../components/Screen";
import { splitAttachedTags } from "../markdown/parse";
import type { ScreenProps } from "../navigation";
import { refreshBots, useApp } from "../store";
import { colors } from "../theme";
import { formatInboxTime, messageTime } from "../time";
import type { Bot, Message, Session } from "../types";

function latest(bot: Bot): Message | undefined {
  const messages = bot.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.kind === "text" && (message.text?.trim() || message.attachments?.length)) return message;
    if (message.kind === "options" && message.card) return message;
  }
  return undefined;
}

function preview(message: Message | undefined): string {
  if (!message) return "Say hello";
  if (message.kind === "options") return message.card?.title ?? "Waiting for you";
  const { text, attached } = splitAttachedTags(message.text ?? "");
  const plain = text.replace(/```[\s\S]*?(```|$)/g, " code ").replace(/[*_~`#>|]/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  const body = plain || (attached.length || message.attachments?.length ? "Attachment" : "");
  return message.role === "user" ? `You: ${body}` : body;
}

function lastActivity(bot: Bot): number {
  const message = latest(bot);
  const tasks = bot.tasks?.reduce((max, task) => Math.max(max, task.updatedAt ?? 0), 0) ?? 0;
  return Math.max(messageTime(message?.at), tasks, bot.createdAt ?? 0);
}

function primaryBot(bots: Bot[], email: string | undefined): Bot | null {
  const visible = bots.filter((bot) => !bot.hidden);
  return visible.find((bot) => bot.chiefOfStaff && !bot.section && !bot.pinned)
    ?? visible.find((bot) => bot.chiefOfStaff && !bot.section && bot.pinned)
    ?? visible.find((bot) => bot.defaultBot && (!bot.defaultBot.person || bot.defaultBot.person === email))
    ?? null;
}

const BotRow = memo(function BotRow({ bot, session, onOpen }: { bot: Bot; session: Session; onOpen: (bot: Bot) => void }) {
  const message = latest(bot);
  const waiting = bot.activity === "waiting-on-you";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bot.name}${bot.unread ? ", unread" : ""}`}
      onPress={() => onOpen(bot)}
      style={({ pressed }) => [inboxStyles.row, pressed && { backgroundColor: colors.surface }]}
    >
      <BotAvatar bot={bot} session={session} size={54} />
      <View style={inboxStyles.rowText}>
        <View style={inboxStyles.rowTop}>
          <Text style={inboxStyles.name} numberOfLines={1}>{bot.title ? `${bot.name} · ${bot.title}` : bot.name}</Text>
          <Text style={[inboxStyles.time, bot.unread && { color: colors.text }]}>{formatInboxTime(message?.at ?? bot.createdAt)}</Text>
        </View>
        <View style={inboxStyles.rowBottom}>
          {bot.busy && !waiting ? (
            <Text style={[inboxStyles.preview, { color: colors.accent }]} numberOfLines={1}>Working…</Text>
          ) : waiting ? (
            <Text style={[inboxStyles.preview, { color: colors.warning }]} numberOfLines={1}>Waiting for you</Text>
          ) : (
            <Text style={[inboxStyles.preview, bot.unread && { color: colors.secondary }]} numberOfLines={1}>{preview(message)}</Text>
          )}
          {bot.unread && <View style={inboxStyles.dot} />}
        </View>
      </View>
    </Pressable>
  );
});

export function InboxScreen({ navigation }: ScreenProps<"Inbox">) {
  const session = useApp((state) => state.session);
  const bots = useApp((state) => state.bots);
  const loading = useApp((state) => state.botsLoading);
  const error = useApp((state) => state.botsError);
  const connected = useApp((state) => state.connected);
  const profile = useApp((state) => state.profile);
  const authEmail = useApp((state) => state.auth?.email);
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");

  const primary = useMemo(() => primaryBot(bots, profile?.email || authEmail), [bots, profile?.email, authEmail]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return bots
      .filter((bot) => !bot.hidden && (query ? `${bot.name} ${bot.title}`.toLowerCase().includes(query) : bot.id !== primary?.id))
      .map((bot) => ({ bot, at: lastActivity(bot) }))
      .sort((a, b) => Number(Boolean(b.bot.pinned)) - Number(Boolean(a.bot.pinned)) || b.at - a.at)
      .map((entry) => entry.bot);
  }, [bots, search, primary?.id]);

  if (!session) return null;

  const open = (bot: Bot) => {
    tap();
    navigation.navigate("Chat", { botId: bot.id });
  };

  const header = !search && primary ? (
    <Pressable accessibilityRole="button" accessibilityLabel={`Open ${primary.name}`} onPress={() => open(primary)} style={inboxStyles.hero}>
      <View>
        <BotAvatar bot={primary} session={session} size={116} />
        {primary.chiefOfStaff && (
          <View style={inboxStyles.badge}>
            <Icon name="star" size={13} color="#ffffff" />
          </View>
        )}
        {primary.unread && <View style={inboxStyles.heroDot} />}
      </View>
      <Text style={inboxStyles.heroName} numberOfLines={1}>{primary.name}</Text>
      {primary.busy && <Text style={[inboxStyles.heroStatus]}>Working…</Text>}
    </Pressable>
  ) : undefined;

  return (
    <Screen edges={["top", "left", "right"]}>
      <View style={inboxStyles.topBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Account" onPress={() => { tap(); navigation.navigate("Account"); }}>
          <InitialAvatar name={profile?.name || session.serverName} size={50} />
        </Pressable>
        {!connected && bots.length > 0 && <Text style={inboxStyles.offline}>Reconnecting…</Text>}
        <CircleButton icon="add" iconSize={30} accessibilityLabel="New bot" onPress={() => navigation.navigate("NewBot")} />
      </View>
      {!!error && bots.length === 0 && <Text style={inboxStyles.error}>{error}</Text>}
      <FlatList
        data={rows}
        keyExtractor={(bot) => bot.id}
        renderItem={({ item }) => <BotRow bot={item} session={session} onOpen={open} />}
        ListHeaderComponent={header}
        ListEmptyComponent={
          loading ? undefined : search ? (
            <EmptyState title="No bots match" body="Try another name." icon="search-outline" />
          ) : primary ? undefined : (
            <EmptyState title="No bots yet" body="Tap + to make your first bot." icon="sparkles-outline" />
          )
        }
        contentContainerStyle={{ paddingBottom: 110 + insets.bottom }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={loading && bots.length > 0} onRefresh={() => void refreshBots()} tintColor={colors.muted} />}
      />
      <View style={[inboxStyles.dock, { bottom: Math.max(insets.bottom, 12) }]}>
        <CircleButton icon="apps-outline" accessibilityLabel="Apps" size={58} onPress={() => navigation.navigate("Apps")} />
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
  badge: { position: "absolute", right: 0, bottom: 6, width: 28, height: 28, borderRadius: 14, backgroundColor: "#f39c12", alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: colors.background },
  heroDot: { position: "absolute", right: 6, top: 6, width: 14, height: 14, borderRadius: 7, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.background },
  heroName: { color: colors.text, fontSize: 17, fontWeight: "500" },
  heroStatus: { color: colors.accent, fontSize: 13, marginTop: -6 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 22, paddingVertical: 12 },
  rowText: { flex: 1, minWidth: 0, gap: 4 },
  rowTop: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  name: { flex: 1, color: colors.text, fontSize: 19, fontWeight: "500" },
  time: { color: colors.muted, fontSize: 14 },
  rowBottom: { flexDirection: "row", alignItems: "center", gap: 10 },
  preview: { flex: 1, color: colors.muted, fontSize: 16.5, lineHeight: 22 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  dock: { position: "absolute", left: 20, right: 20, flexDirection: "row", alignItems: "center", gap: 12 },
  search: { flex: 1, height: 58, borderRadius: 29, backgroundColor: "#2b2b2bf2", borderWidth: 1, borderColor: "#ffffff1a", flexDirection: "row", alignItems: "center", paddingHorizontal: 18, gap: 10 },
  searchInput: { flex: 1, color: colors.text, fontSize: 18, paddingVertical: 12 },
});
