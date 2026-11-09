import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from "react-native";
import { loadPlanUsage } from "../api";
import { colors, styles } from "../theme";
import type { Session } from "../types";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";

export function AccountSheet({
  visible,
  session,
  onClose,
  onSignOut,
}: {
  visible: boolean;
  session: Session;
  onClose: () => void;
  onSignOut: () => void;
}) {
  const [usage, setUsage] = useState<number | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setUsage(null);
    void loadPlanUsage(session).then((report) => {
      if (cancelled) return;
      const signedIn = report.providers.filter((provider) =>
        provider.ok && provider.weekly.available && provider.weekly.usedPercent !== null,
      );
      if (signedIn.length === 0) return;
      setUsage(Math.max(...signedIn.map((provider) => provider.weekly.usedPercent ?? 0)));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [visible, session]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.screen, Platform.OS === "android" && { paddingTop: StatusBar.currentHeight }]}>
        <View style={accountStyles.topBar}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close account" onPress={onClose} style={accountStyles.circle}>
            <Icon name="close" />
          </Pressable>
        </View>
        <View style={accountStyles.content}>
          <View style={accountStyles.card}>
            <View style={accountStyles.profileRow}>
              <Avatar name={session.serverName} url={null} size={38} circular />
              <View style={accountStyles.profileText}>
                <Text style={accountStyles.profileName} numberOfLines={1}>{session.serverName}</Text>
                <Text style={styles.subtitle} numberOfLines={1}>{new URL(session.origin).host} · Dotbox session</Text>
              </View>
            </View>
            <View style={accountStyles.divider} />
            <View style={accountStyles.row}>
              <Text style={accountStyles.label}>Usage</Text>
              <Text style={styles.muted}>{usage === null ? "—" : `${Math.round(usage)}%`}</Text>
            </View>
            <View style={accountStyles.divider} />
            <View style={accountStyles.rowColumn}>
              <Text style={accountStyles.label}>Signed in as</Text>
              <Text style={styles.subtitle} numberOfLines={2}>{session.sessionLabel}</Text>
            </View>
          </View>
          <Pressable accessibilityRole="button" onPress={onSignOut} style={({ pressed }) => [accountStyles.card, pressed && accountStyles.pressed]}>
            <Text style={accountStyles.signOut}>Sign out</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const accountStyles = StyleSheet.create({
  topBar: { minHeight: 84, justifyContent: "center", paddingHorizontal: 20 },
  circle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.raised,
    alignItems: "center",
    justifyContent: "center",
  },
  content: { paddingHorizontal: 20, gap: 22 },
  card: { backgroundColor: colors.surface, borderRadius: 20, overflow: "hidden" },
  profileRow: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16 },
  profileText: { flex: 1, minWidth: 0 },
  profileName: { color: colors.text, fontSize: 19, fontWeight: "600" },
  divider: { height: 1, backgroundColor: colors.border, marginLeft: 16 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 18 },
  rowColumn: { padding: 18 },
  label: { color: colors.text, fontSize: 18, fontWeight: "500" },
  signOut: { color: colors.danger, fontSize: 18, fontWeight: "600", padding: 18 },
  pressed: { opacity: 0.7 },
});
