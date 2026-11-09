import { Image, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";

export function Avatar({ name, url }: { name: string; url: string | null }) {
  return url ? (
    <Image source={{ uri: url }} style={avatarStyles.avatar} />
  ) : (
    <View style={avatarStyles.avatar}>
      <Text style={avatarStyles.initial}>{name.trim().charAt(0).toUpperCase() || "D"}</Text>
    </View>
  );
}

const avatarStyles = StyleSheet.create({
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.raised,
    alignItems: "center",
    justifyContent: "center",
  },
  initial: { color: colors.accent, fontWeight: "700", fontSize: 18 },
});
