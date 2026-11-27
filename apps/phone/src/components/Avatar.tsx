import { memo } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { FluffyAnimated, FluffyStill, type FluffyMood } from "../mascot/Fluffy";
import { colors } from "../theme";
import type { Bot, Session } from "../types";
import { attachmentUrl, authHeaders } from "../api";

export const BotAvatar = memo(function BotAvatar({
  bot,
  session,
  size = 52,
  mood,
  playful = false,
}: {
  bot: Pick<Bot, "name" | "color" | "mascotFaceColor" | "avatarUrl"> & { avatarCrop?: string; mascotBody?: string | null };
  session: Session | null;
  size?: number;
  mood?: FluffyMood;
  playful?: boolean;
}) {
  if (bot.avatarUrl && session && bot.avatarCrop !== "mascot") {
    return (
      <Image
        source={{ uri: attachmentUrl(session, bot.avatarUrl), headers: authHeaders(session) }}
        style={{ width: size, height: size, borderRadius: bot.avatarCrop === "square" ? size * 0.18 : bot.avatarCrop === "rounded" ? size * 0.3 : size / 2 }}
      />
    );
  }
  if (mood) return <FluffyAnimated color={bot.color} faceColor={bot.mascotFaceColor} body={bot.mascotBody} size={size} mood={mood} accessibilityLabel={bot.name} onPress={playful ? () => undefined : undefined} />;
  return <FluffyStill color={bot.color} faceColor={bot.mascotFaceColor} body={bot.mascotBody} size={size} />;
});

export function InitialAvatar({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <View style={[avatarStyles.initial, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={[avatarStyles.initialText, { fontSize: size * 0.4 }]}>{name.trim().charAt(0).toUpperCase() || "D"}</Text>
    </View>
  );
}

const avatarStyles = StyleSheet.create({
  initial: { backgroundColor: colors.raised, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.edge },
  initialText: { color: colors.secondary, fontWeight: "600" },
});
