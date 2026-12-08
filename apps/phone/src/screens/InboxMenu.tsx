import { useNavigation } from "@react-navigation/native";
import { useRef } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { BotAvatar, InitialAvatar } from "../components/Avatar";
import { tap } from "../components/Buttons";
import { Icon, type IconName } from "../components/Icon";
import type { MenuControls } from "../components/SwipeUpMenu";
import type { RootStackParamList } from "../navigation";
import { useApp } from "../store";
import { colors } from "../theme";
import type { Bot, Session } from "../types";

type Destination = { [Name in keyof RootStackParamList]: RootStackParamList[Name] extends undefined ? Name : never }[keyof RootStackParamList];

interface Tile {
  label: string;
  icon: IconName;
  to: Destination | "BotMap";
  tint: string;
  adminOnly?: boolean;
}

const TILES: Tile[] = [
  { label: "New bot", icon: "add", to: "NewBot", tint: colors.accent },
  { label: "Group chat", icon: "people", to: "NewGroup", tint: "#A07BEA" },
  { label: "Team map", icon: "git-network", to: "BotMap", tint: "#3CC7B4" },
  { label: "Apps", icon: "apps", to: "Apps", tint: "#3CC4E0", adminOnly: true },
  { label: "Computers", icon: "desktop", to: "Computers", tint: "#44C98A", adminOnly: true },
  { label: "AI models", icon: "sparkles", to: "Providers", tint: "#F47FB1", adminOnly: true },
  { label: "Usage", icon: "stats-chart", to: "Usage", tint: "#F7A85C", adminOnly: true },
  { label: "Vault", icon: "key", to: "Vault", tint: "#EDC257", adminOnly: true },
  { label: "Devices", icon: "phone-portrait", to: "Devices", tint: "#6AA2F5", adminOnly: true },
];

function greeting(name: string): string {
  const hour = new Date().getHours();
  const part = hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const first = name.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

function TileButton({ tile, disabled, onPress }: { tile: Tile; disabled: boolean; onPress: () => void }) {
  const scale = useRef(new Animated.Value(1)).current;
  const press = (to: number) => Animated.spring(scale, { toValue: to, friction: 6, tension: 260, useNativeDriver: true }).start();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tile.label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPressIn={() => press(0.9)}
      onPressOut={() => press(1)}
      onPress={onPress}
      style={[menuStyles.tile, disabled && { opacity: 0.35 }]}
    >
      <Animated.View style={[menuStyles.tileIcon, { backgroundColor: `${tile.tint}2e`, borderColor: `${tile.tint}55`, transform: [{ scale }] }]}>
        <Icon name={tile.icon} size={24} color={tile.tint} />
      </Animated.View>
      <Text style={menuStyles.tileLabel} numberOfLines={1}>{tile.label}</Text>
    </Pressable>
  );
}

export function InboxMenu({
  controls,
  session,
  bots,
  clientOnly,
  onOpenMap,
}: {
  controls: MenuControls;
  session: Session;
  bots: Bot[];
  clientOnly: boolean;
  onOpenMap: () => void;
}) {
  const navigation = useNavigation();
  const profile = useApp((state) => state.profile);
  const visible = bots.filter((bot) => !bot.hidden);
  const waiting = visible.filter((bot) => bot.activity === "waiting-on-you");
  const working = visible.filter((bot) => bot.busy && bot.activity !== "waiting-on-you");
  const summary = [
    `${visible.length} ${visible.length === 1 ? "bot" : "bots"}`,
    working.length ? `${working.length} working` : "",
    waiting.length ? `${waiting.length} ${waiting.length === 1 ? "needs" : "need"} you` : "",
  ].filter(Boolean).join(" · ");

  const go = (run: () => void) => {
    tap();
    controls.close(run);
  };

  return (
    <View style={menuStyles.body}>
      <View style={menuStyles.head}>
        <Text style={menuStyles.hello} numberOfLines={1}>{greeting(profile?.name ?? "")}</Text>
        <Text style={menuStyles.summary} numberOfLines={1}>{summary}</Text>
      </View>

      {waiting.length > 0 && (
        <View style={menuStyles.waiting}>
          {waiting.slice(0, 3).map((bot) => (
            <Pressable
              key={bot.id}
              accessibilityRole="button"
              accessibilityLabel={`${bot.name} is waiting for you`}
              onPress={() => go(() => navigation.navigate("Chat", { botId: bot.id }))}
              style={({ pressed }) => [menuStyles.waitingRow, pressed && { backgroundColor: "#ffffff12" }]}
            >
              <BotAvatar bot={bot} session={session} size={34} />
              <Text style={menuStyles.waitingName} numberOfLines={1}>{bot.name}</Text>
              <Text style={menuStyles.waitingTag}>Needs you</Text>
              <Icon name="chevron-forward" size={16} color={colors.muted} />
            </Pressable>
          ))}
        </View>
      )}

      <View style={menuStyles.grid}>
        {TILES.map((tile) => (
          <TileButton
            key={tile.to}
            tile={tile}
            disabled={Boolean(tile.adminOnly && clientOnly)}
            onPress={() => go(() => (tile.to === "BotMap" ? onOpenMap() : navigation.navigate(tile.to)))}
          />
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Account and settings"
        onPress={() => go(() => navigation.navigate("Account"))}
        style={({ pressed }) => [menuStyles.account, pressed && { backgroundColor: "#ffffff14" }]}
      >
        <InitialAvatar name={profile?.name || session.serverName} size={40} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={menuStyles.accountName} numberOfLines={1}>{profile?.name || "Account"}</Text>
          <Text style={menuStyles.accountSub} numberOfLines={1}>{session.serverName}</Text>
        </View>
        <Icon name="settings-outline" size={20} color={colors.secondary} />
      </Pressable>
    </View>
  );
}

const menuStyles = StyleSheet.create({
  body: { gap: 18, paddingTop: 12 },
  head: { alignItems: "center", gap: 4 },
  hello: { color: colors.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 },
  summary: { color: colors.muted, fontSize: 14.5 },
  waiting: { borderRadius: 20, backgroundColor: "#F5A52414", borderWidth: StyleSheet.hairlineWidth, borderColor: "#F5A52455", overflow: "hidden" },
  waitingRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  waitingName: { flex: 1, color: colors.text, fontSize: 16, fontWeight: "500" },
  waitingTag: { color: colors.warning, fontSize: 13, fontWeight: "600" },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  tile: { width: "20%", alignItems: "center", gap: 7 },
  tileIcon: { width: 54, height: 54, borderRadius: 19, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  tileLabel: { color: colors.secondary, fontSize: 12, fontWeight: "500" },
  account: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 20, backgroundColor: "#ffffff0d" },
  accountName: { color: colors.text, fontSize: 16, fontWeight: "600" },
  accountSub: { color: colors.muted, fontSize: 13, marginTop: 2 },
});
