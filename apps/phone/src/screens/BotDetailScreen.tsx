import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { renameBot } from "../api";
import { Avatar } from "../components/Avatar";
import { Button } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { notificationKey } from "../notifications";
import { colors, styles } from "../theme";
import type { Bot, Session } from "../types";

export function BotDetailScreen({
  session,
  bot,
  onBack,
  onFiles,
  onComputer,
  onRenamed,
}: {
  session: Session;
  bot: Bot;
  onBack: () => void;
  onFiles: () => void;
  onComputer: () => void;
  onRenamed: (bot: Bot) => void;
}) {
  const [notifications, setNotifications] = useState(true);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(bot.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(notificationKey(bot.id)).then((stored) => {
      if (!cancelled) setNotifications(stored !== "false");
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [bot.id]);

  const toggleNotifications = (value: boolean) => {
    setNotifications(value);
    void AsyncStorage.setItem(notificationKey(bot.id), String(value)).catch(() => {
      setNotifications(!value);
      setError("Could not save this notification setting.");
    });
  };

  const saveName = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setError("");
    try {
      const updated = await renameBot(session, bot.id, trimmed);
      onRenamed(updated);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.screen}>
      <View style={detailStyles.topBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to chat" onPress={onBack} style={detailStyles.circle}>
          <Icon name="back" size={26} />
        </Pressable>
      </View>
      <View style={detailStyles.identity}>
        <Avatar name={bot.name} url={bot.avatarUrl} color={bot.color} size={112} />
        <Text style={detailStyles.name}>{bot.name}{bot.title ? ` · ${bot.title}` : ""}</Text>
        <Button label="Edit" onPress={() => { setName(bot.name); setError(""); setEditing(true); }} style={detailStyles.edit} />
      </View>
      <View style={detailStyles.content}>
        <View style={detailStyles.card}>
          <Pressable accessibilityRole="button" onPress={onFiles} style={({ pressed }) => [detailStyles.row, pressed && detailStyles.pressed]}>
            <View style={detailStyles.rowLeading}>
              <Icon name="library" color={colors.muted} />
              <Text style={detailStyles.label}>Library</Text>
            </View>
            <Icon name="chevron" size={20} color={colors.muted} />
          </Pressable>
          <View style={detailStyles.divider} />
          <Pressable accessibilityRole="button" onPress={onComputer} style={({ pressed }) => [detailStyles.row, pressed && detailStyles.pressed]}>
            <View style={detailStyles.rowLeading}>
              <Icon name="computer" color={colors.muted} />
              <Text style={detailStyles.label}>Computer</Text>
            </View>
            <View style={detailStyles.trailing}>
              <Text style={styles.muted}>{bot.busy ? "Working…" : "Idle"}</Text>
              <Icon name="chevron" size={20} color={colors.muted} />
            </View>
          </Pressable>
        </View>
        <View style={detailStyles.card}>
          <View style={detailStyles.row}>
            <Text style={detailStyles.label}>Notifications</Text>
            <Switch
              accessibilityLabel={`Notifications for ${bot.name}`}
              value={notifications}
              onValueChange={toggleNotifications}
              trackColor={{ false: colors.border, true: colors.accent }}
              thumbColor={colors.text}
            />
          </View>
        </View>
        <Text style={[styles.muted, detailStyles.note]}>Get notified when this bot finishes or is waiting for you</Text>
        {!!error && !editing && <Text style={styles.error}>{error}</Text>}
      </View>
      <Modal visible={editing} transparent animationType="fade" onRequestClose={() => setEditing(false)}>
        <View style={detailStyles.modalBackdrop}>
          <View style={detailStyles.dialog}>
            <Text style={styles.title}>Rename bot</Text>
            <TextInput
              autoFocus
              value={name}
              onChangeText={setName}
              placeholder="Bot name"
              placeholderTextColor={colors.muted}
              style={styles.input}
              maxLength={80}
              editable={!saving}
              onSubmitEditing={() => void saveName()}
            />
            {!!error && <Text style={styles.error}>{error}</Text>}
            <View style={detailStyles.dialogActions}>
              <Button label="Cancel" onPress={() => setEditing(false)} disabled={saving} style={detailStyles.dialogButton} />
              <Button label="Save" primary loading={saving} disabled={!name.trim()} onPress={() => void saveName()} style={detailStyles.dialogButton} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const detailStyles = StyleSheet.create({
  topBar: { minHeight: 80, justifyContent: "center", paddingHorizontal: 20 },
  circle: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  identity: { alignItems: "center", paddingHorizontal: 24, paddingTop: 12, paddingBottom: 24 },
  name: { color: colors.text, fontSize: 25, lineHeight: 32, fontWeight: "700", textAlign: "center", marginTop: 20 },
  edit: { marginTop: 14, paddingVertical: 8, paddingHorizontal: 24, borderRadius: 20 },
  content: { paddingHorizontal: 20 },
  card: { backgroundColor: colors.surface, borderRadius: 20, overflow: "hidden", marginBottom: 22 },
  row: { minHeight: 62, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 18 },
  rowLeading: { flexDirection: "row", alignItems: "center", gap: 14 },
  trailing: { flexDirection: "row", alignItems: "center", gap: 10 },
  label: { color: colors.text, fontSize: 18, fontWeight: "500" },
  divider: { height: 1, backgroundColor: colors.border, marginLeft: 54 },
  note: { paddingHorizontal: 14, marginTop: -10 },
  pressed: { backgroundColor: colors.raised },
  modalBackdrop: { flex: 1, backgroundColor: "#000000aa", justifyContent: "center", padding: 24 },
  dialog: { backgroundColor: colors.surface, borderRadius: 20, padding: 20, gap: 16 },
  dialogActions: { flexDirection: "row", justifyContent: "flex-end", gap: 10 },
  dialogButton: { minWidth: 90 },
});
