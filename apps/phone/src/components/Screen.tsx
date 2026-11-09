import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { SafeAreaView, type Edge } from "react-native-safe-area-context";
import { styles } from "../theme";

export const COLUMN_WIDTH = 820;

export function useLandscape(): boolean {
  const { width, height } = useWindowDimensions();
  return width > height;
}

export function Screen({
  children,
  edges = ["top", "left", "right"],
  style,
  wide = false,
}: {
  children: ReactNode;
  edges?: Edge[];
  style?: StyleProp<ViewStyle>;
  wide?: boolean;
}) {
  return (
    <SafeAreaView edges={edges} style={[styles.screen, style]}>
      <View style={wide ? screenStyles.wide : screenStyles.column}>{children}</View>
    </SafeAreaView>
  );
}

const screenStyles = StyleSheet.create({
  wide: { flex: 1 },
  column: { flex: 1, width: "100%", maxWidth: COLUMN_WIDTH, alignSelf: "center" },
});
