import { Image, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";

const avatarColors: Record<string, string> = {
  green: "#009957",
  blue: "#377FE6",
  red: "#D94B52",
  orange: "#E78531",
  purple: "#8057C8",
  cyan: "#0EA5C6",
  pink: "#D84F8B",
  yellow: "#D8A729",
  teal: "#01A492",
  coral: "#E5634E",
  silver: "#A8ADB4",
  chrome: "#B3BAC4",
};

export function Avatar({
  name,
  url,
  color,
  size = 48,
  circular = false,
}: {
  name: string;
  url: string | null;
  color?: string;
  size?: number;
  circular?: boolean;
}) {
  const avatarStyle = [
    avatarStyles.avatar,
    {
      width: size,
      height: size,
      borderRadius: circular ? size / 2 : size * 0.31,
      backgroundColor: color ? avatarColors[color] ?? color : colors.raised,
    },
  ];
  return url ? (
    <Image source={{ uri: url }} style={avatarStyle} />
  ) : (
    <View style={avatarStyle}>
      <Text style={[avatarStyles.initial, { fontSize: size * 0.38 }]}>{name.trim().charAt(0).toUpperCase() || "D"}</Text>
    </View>
  );
}

const avatarStyles = StyleSheet.create({
  avatar: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  initial: { color: colors.text, fontWeight: "700" },
});
