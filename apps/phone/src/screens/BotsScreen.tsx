import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { createBot } from "../api";
import { AccountSheet } from "../components/AccountSheet";
import { Avatar } from "../components/Avatar";
import { Button } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { notificationKey } from "../notifications";
import { colors, styles } from "../theme";
import { formatInboxTime, messageTime } from "../time";
import type { Bot, Message, Session } from "../types";

interface BotsScreenProps {
  session: Session;
  bots: Bot[];
  loading: boolean;
  connected: boolean;
  error: string;
  onRefresh: () => void;
  onSelect: (bot: Bot) => void;
  onCreated: (bot: Bot) => void;
  onSignOut: () => void;
}

function latestMessage(bot: Bot): Message | undefined {
  return bot.messages?.reduce<Message | undefined>((latest, message) =>
    messageTime(message.at) >= messageTime(latest?.at) ? message : latest, undefined);
}

function displayName(bot: Bot): string {
  return `${bot.name}${bot.title ? ` · ${bot.title}` : ""}`;
}

export function BotsScreen({
  session,
  bots,
  loading,
  error,
  onRefresh,
  onSelect,
  onCreated,
  onSignOut,
}: BotsScreenProps) {
  const [search, setSearch] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [notifications, setNotifications] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    void Promise.all(bots.map(async (bot) => {
      const stored = await AsyncStorage.getItem(notificationKey(bot.id));
      return [bot.id, stored !== "false"] as const;
    })).then((entries) => {
      if (!cancelled) setNotifications(Object.fromEntries(entries));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [bots.map((bot) => bot.id).join("|")]);

  const visibleBots = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return bots
      .filter((bot) => !query || displayName(bot).toLocaleLowerCase().includes(query))
      .toSorted((left, right) => messageTime(latestMessage(right)?.at) - messageTime(latestMessage(left)?.at));
  }, [bots, search]);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setCreateError("");
    try {
      const bot = await createBot(session, trimmed);
      setCreateOpen(false);
      setName("");
      onCreated(bot);
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  };

  return (
    <View style={styles.screen}>
      <View style={inboxStyles.topBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Open account" onPress={() => setAccountOpen(true)}>
          <Avatar name={session.serverName} url={null} size={52} circular />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Create bot" onPress={() => setCreateOpen(true)} style={inboxStyles.circle}>
          <Icon name="plus" size={28} />
        </Pressable>
      </View>
      {!!error && <Text style={[styles.error, inboxStyles.error]}>{error}</Text>}
      <FlatList
        data={visibleBots}
        keyExtractor={(bot) => bot.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={visibleBots.length === 0 ? inboxStyles.emptyContainer : inboxStyles.list}
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />
        }
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.title}>{loading ? "Loading bots…" : search ? "No matching bots" : "No bots yet"}</Text>
            <Text style={[styles.muted, inboxStyles.emptyText]}>
              {search ? "Try another name." : "Tap + to create your first bot."}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const latest = latestMessage(item);
          const unread = item.unread && notifications[item.id] !== false;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${item.name}`}
              onPress={() => onSelect(item)}
              style={({ pressed }) => [inboxStyles.row, pressed && inboxStyles.pressed]}
            >
              <Avatar name={item.name} url={item.avatarUrl} color={item.color} size={52} />
              <View style={inboxStyles.rowText}>
                <View style={inboxStyles.nameLine}>
                  <Text style={inboxStyles.name} numberOfLines={1}>{displayName(item)}</Text>
                  <Text style={inboxStyles.time}>{formatInboxTime(latest?.at)}</Text>
                </View>
                <View style={inboxStyles.previewLine}>
                  <Text style={inboxStyles.preview} numberOfLines={1}>
                    {latest?.text?.trim() || latest?.card?.title || (latest?.attachments?.length ? "Attachment" : "No messages yet")}
                  </Text>
                  {unread && <View style={inboxStyles.unread} />}
                </View>
              </View>
            </Pressable>
          );
        }}
      />
      <View style={inboxStyles.searchWrap}>
        <Icon name="search" size={24} color={colors.muted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search"
          placeholderTextColor={colors.muted}
          style={inboxStyles.search}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
      </View>
      <AccountSheet visible={accountOpen} session={session} onClose={() => setAccountOpen(false)} onSignOut={onSignOut} />
      <Modal visible={createOpen} transparent animationType="fade" onRequestClose={() => setCreateOpen(false)}>
        <View style={inboxStyles.modalBackdrop}>
          <View style={inboxStyles.dialog}>
            <Text style={styles.title}>New bot</Text>
            <TextInput
              autoFocus
              value={name}
              onChangeText={setName}
              placeholder="Bot name"
              placeholderTextColor={colors.muted}
              style={styles.input}
              maxLength={80}
              editable={!creating}
              onSubmitEditing={() => void create()}
            />
            {!!createError && <Text style={styles.error}>{createError}</Text>}
            <View style={inboxStyles.dialogActions}>
              <Button label="Cancel" onPress={() => setCreateOpen(false)} disabled={creating} style={inboxStyles.dialogButton} />
              <Button label="Create" primary loading={creating} disabled={!name.trim()} onPress={() => void create()} style={inboxStyles.dialogButton} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const inboxStyles = StyleSheet.create({
  topBar: { minHeight: 88, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20 },
  circle: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  error: { marginHorizontal: 16, marginBottom: 8, padding: 12, borderRadius: 10, backgroundColor: "#29191d" },
  list: { paddingTop: 10, paddingBottom: 104 },
  emptyContainer: { flexGrow: 1, paddingBottom: 90 },
  emptyText: { textAlign: "center", marginTop: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 24, paddingVertical: 11 },
  pressed: { backgroundColor: colors.surface },
  rowText: { flex: 1, minWidth: 0, gap: 5 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { color: colors.text, fontSize: 18, lineHeight: 23, fontWeight: "700", flex: 1, minWidth: 0 },
  time: { color: colors.muted, fontSize: 12 },
  previewLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  preview: { flex: 1, color: colors.muted, fontSize: 15, lineHeight: 21 },
  unread: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  searchWrap: {
    position: "absolute",
    bottom: 16,
    left: 24,
    right: 24,
    minHeight: 58,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 29,
    backgroundColor: colors.raised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  search: { flex: 1, color: colors.text, fontSize: 17, paddingVertical: 14 },
  modalBackdrop: { flex: 1, backgroundColor: "#000000aa", justifyContent: "center", padding: 24 },
  dialog: { backgroundColor: colors.surface, borderRadius: 20, padding: 20, gap: 16 },
  dialogActions: { flexDirection: "row", justifyContent: "flex-end", gap: 10 },
  dialogButton: { minWidth: 90 },
});
