import { FlatList, RefreshControl, StyleSheet, Text, Pressable, View } from "react-native";
import { Avatar } from "../components/Avatar";
import { Button } from "../components/Buttons";
import { colors, styles } from "../theme";
import type { Bot, Session } from "../types";

interface BotsScreenProps {
  session: Session;
  bots: Bot[];
  loading: boolean;
  connected: boolean;
  error: string;
  onRefresh: () => void;
  onSelect: (bot: Bot) => void;
  onFiles: (bot: Bot) => void;
  onSignOut: () => void;
}

export function BotsScreen({ session, bots, loading, connected, error, onRefresh, onSelect, onFiles, onSignOut }: BotsScreenProps) {
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>Dotbox</Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {session.serverName} · {connected ? "Live" : "Reconnecting"}
          </Text>
        </View>
        <Button label="Sign out" onPress={onSignOut} style={botStyles.signOut} />
      </View>
      {!!error && <Text style={[styles.error, botStyles.error]}>{error}</Text>}
      <FlatList
        data={bots}
        keyExtractor={(bot) => bot.id}
        contentContainerStyle={bots.length === 0 ? botStyles.emptyContainer : botStyles.list}
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />
        }
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.title}>{loading ? "Loading bots…" : "No bots yet"}</Text>
            <Text style={[styles.muted, botStyles.emptyText]}>Create a bot in Dotbox on your computer, then pull to refresh.</Text>
          </View>
        }
        renderItem={({ item }) => (
          <View style={botStyles.row}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${item.name}`}
              onPress={() => onSelect(item)}
              style={({ pressed }) => [botStyles.rowMain, pressed && botStyles.pressed]}
            >
              <View>
                <Avatar name={item.name} url={item.avatarUrl} />
                {item.busy && <View style={botStyles.busyDot} />}
              </View>
              <View style={botStyles.rowText}>
                <Text style={botStyles.name} numberOfLines={1}>{item.name}</Text>
                <Text style={styles.subtitle} numberOfLines={1}>{item.title || (item.busy ? "Working…" : "Ready")}</Text>
              </View>
              {item.unread && <View style={botStyles.unread} />}
              <Text style={botStyles.chevron}>›</Text>
            </Pressable>
            <Button label="Files" onPress={() => onFiles(item)} style={botStyles.files} />
          </View>
        )}
      />
    </View>
  );
}

const botStyles = StyleSheet.create({
  signOut: { paddingVertical: 9, paddingHorizontal: 12 },
  error: { padding: 14, backgroundColor: "#29191d" },
  list: { paddingVertical: 8 },
  emptyContainer: { flexGrow: 1 },
  emptyText: { textAlign: "center", marginTop: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 14,
    marginVertical: 5,
    padding: 8,
    borderRadius: 15,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  rowMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 13, padding: 6, borderRadius: 10 },
  pressed: { backgroundColor: colors.raised },
  files: { paddingVertical: 10, paddingHorizontal: 12 },
  rowText: { flex: 1, minWidth: 0 },
  name: { color: colors.text, fontSize: 17, fontWeight: "600" },
  unread: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  busyDot: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 13,
    height: 13,
    borderRadius: 7,
    backgroundColor: colors.accent,
    borderWidth: 3,
    borderColor: colors.surface,
  },
  chevron: { color: colors.muted, fontSize: 28, fontWeight: "300" },
});
