import { Platform, StyleSheet } from "react-native";

export const colors = {
  background: "#161616",
  surface: "#242424",
  raised: "#2e2e2e",
  pressed: "#383838",
  border: "#3a3a3a",
  hairline: "#333333",
  text: "#f4f4f4",
  secondary: "#c9c9c9",
  muted: "#8d8d8d",
  faint: "#5f5f5f",
  accent: "#14a37f",
  accentText: "#ffffff",
  lime: "#a7f36b",
  danger: "#ff6b6b",
  warning: "#f0b54a",
  bubbleBot: "#242424",
  bubbleUser: "#3a3a3a",
  code: "#1c1c1c",
};

export const fonts = {
  mono: Platform.select({ ios: "Menlo", default: "monospace" }),
};

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  header: {
    minHeight: 64,
    paddingHorizontal: 18,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  headerText: { flex: 1, minWidth: 0 },
  title: { color: colors.text, fontSize: 21, fontWeight: "700" },
  subtitle: { color: colors.muted, fontSize: 13, marginTop: 3 },
  body: { color: colors.text, fontSize: 16, lineHeight: 23 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  button: {
    borderRadius: 14,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundColor: colors.text },
  secondary: { backgroundColor: colors.raised },
  primaryText: { color: colors.background, fontSize: 16, fontWeight: "700" },
  secondaryText: { color: colors.text, fontSize: 16, fontWeight: "600" },
  disabled: { opacity: 0.45 },
  input: {
    color: colors.text,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
  },
});
