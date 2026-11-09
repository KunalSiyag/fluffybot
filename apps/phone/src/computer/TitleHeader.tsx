import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { CircleButton } from "../components/Buttons";
import { listStyles } from "../components/List";
import { colors } from "../theme";

export function TitleHeader({
  title,
  subtitle,
  dot,
  right,
}: {
  title: string;
  subtitle?: string;
  dot?: string;
  right?: ReactNode;
}) {
  const navigation = useNavigation();
  return (
    <View style={listStyles.header}>
      <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
      <View style={headerStyles.text}>
        <Text style={headerStyles.title} numberOfLines={1}>{title}</Text>
        {!!subtitle && (
          <View style={headerStyles.subtitleRow}>
            {!!dot && <View style={[headerStyles.dot, { backgroundColor: dot }]} />}
            <Text style={headerStyles.subtitle} numberOfLines={1}>{subtitle}</Text>
          </View>
        )}
      </View>
      <View style={headerStyles.right}>{right}</View>
    </View>
  );
}

const headerStyles = StyleSheet.create({
  text: { flex: 1, minWidth: 0, alignItems: "center" },
  title: { color: colors.text, fontSize: 17, fontWeight: "600", textAlign: "center" },
  subtitleRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2, maxWidth: "100%" },
  dot: { width: 7, height: 7, borderRadius: 4 },
  subtitle: { color: colors.muted, fontSize: 13, flexShrink: 1 },
  right: { width: 50, flexDirection: "row", justifyContent: "flex-end" },
});
