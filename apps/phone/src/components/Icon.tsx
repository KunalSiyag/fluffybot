import { StyleSheet, View } from "react-native";
import { colors } from "../theme";

type IconName = "back" | "chevron" | "plus" | "close" | "more" | "search" | "library" | "computer";

export function Icon({ name, size = 22, color = colors.text }: { name: IconName; size?: number; color?: string }) {
  if (name === "more") {
    return <View style={[iconStyles.dots, { width: size, height: size }]}>
      {[0, 1, 2].map((dot) => <View key={dot} style={[iconStyles.dot, { backgroundColor: color }]} />)}
    </View>;
  }
  if (name === "plus" || name === "close") {
    return <View style={{ width: size, height: size, transform: name === "close" ? [{ rotate: "45deg" }] : undefined }}>
      <View style={[iconStyles.plusLine, { backgroundColor: color, width: size * 0.62, top: size / 2 - 1, left: size * 0.19 }]} />
      <View style={[iconStyles.plusLine, { backgroundColor: color, height: size * 0.62, width: 2, left: size / 2 - 1, top: size * 0.19 }]} />
    </View>;
  }
  if (name === "back" || name === "chevron") {
    return <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <View style={[iconStyles.chevron, {
        width: size * 0.38,
        height: size * 0.38,
        borderColor: color,
        transform: [{ rotate: name === "back" ? "45deg" : "225deg" }],
      }]} />
    </View>;
  }
  if (name === "search") {
    return <View style={{ width: size, height: size }}>
      <View style={[iconStyles.searchRing, { borderColor: color, width: size * 0.58, height: size * 0.58 }]} />
      <View style={[iconStyles.searchHandle, { backgroundColor: color, left: size * 0.57, top: size * 0.62, width: size * 0.32 }]} />
    </View>;
  }
  return <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
    <View style={[
      name === "library" ? iconStyles.library : iconStyles.computer,
      { borderColor: color, width: size * 0.78, height: size * (name === "library" ? 0.72 : 0.58) },
    ]} />
    {name === "computer" && <View style={[iconStyles.computerStand, { backgroundColor: color }]} />}
  </View>;
}

const iconStyles = StyleSheet.create({
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  dot: { width: 3, height: 3, borderRadius: 2 },
  plusLine: { position: "absolute", height: 2, borderRadius: 1 },
  chevron: { borderLeftWidth: 2, borderBottomWidth: 2, borderBottomLeftRadius: 2 },
  searchRing: { borderWidth: 2, borderRadius: 20 },
  searchHandle: { position: "absolute", height: 2, transform: [{ rotate: "45deg" }], borderRadius: 1 },
  library: { borderWidth: 1.7, borderRadius: 3 },
  computer: { borderWidth: 1.7, borderRadius: 3 },
  computerStand: { width: 8, height: 2, marginTop: 3, borderRadius: 1 },
});
