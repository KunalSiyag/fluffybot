import { Platform, StyleSheet } from "react-native";

export const colors = {
  background: "#0D0E15",
  surface: "#171923",
  raised: "#20232F",
  pressed: "#2B2F40",
  border: "#2E3243",
  hairline: "#242736",
  text: "#F4F5FB",
  secondary: "#C5C9DB",
  muted: "#8E93AC",
  faint: "#5D627A",
  accent: "#7C8AFF",
  accentFill: "#4C5EFF",
  accentSoft: "#4C5EFF26",
  accentText: "#ffffff",
  lime: "#6FE3A5",
  danger: "#FF6B7A",
  dangerSoft: "#FF6B7A1F",
  warning: "#FFC24A",
  warningSoft: "#FFC24A1F",
  bubbleBot: "#191B26",
  bubbleUser: "#3D4BD8",
  code: "#11121A",
  /** A hairline of light on a dark control, which lifts it off the page. */
  edge: "#ffffff12",
  scrim: "#05060Bcc",
};

export const radius = { small: 12, control: 16, card: 22, sheet: 28 };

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
  title: { color: colors.text, fontSize: 21, fontWeight: "700", letterSpacing: -0.3 },
  subtitle: { color: colors.muted, fontSize: 13, marginTop: 3 },
  body: { color: colors.text, fontSize: 16, lineHeight: 23 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  button: {
    minHeight: 52,
    borderRadius: radius.control,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundColor: colors.accentFill },
  secondary: { backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  primaryText: { color: colors.accentText, fontSize: 16.5, fontWeight: "700", letterSpacing: -0.1 },
  secondaryText: { color: colors.text, fontSize: 16.5, fontWeight: "600", letterSpacing: -0.1 },
  disabled: { opacity: 0.45 },
  input: {
    minHeight: 54,
    color: colors.text,
    backgroundColor: colors.surface,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16.5,
  },
});
