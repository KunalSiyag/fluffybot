import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { colors } from "../theme";
import { CircleButton, tap } from "./Buttons";
import { Icon, type IconName } from "./Icon";

export function Group({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const items = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[listStyles.group, style]}>
      {items.map((child, index) => (
        <Fragment key={child.key ?? index}>
          {index > 0 && <View style={listStyles.divider} />}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

export function SectionLabel({ children }: { children: string }) {
  return <Text style={listStyles.sectionLabel}>{children}</Text>;
}

export function Note({ children }: { children: ReactNode }) {
  return <Text style={listStyles.note}>{children}</Text>;
}

interface RowProps {
  title: string;
  subtitle?: string;
  value?: string;
  icon?: IconName;
  leading?: ReactNode;
  onPress?: () => void;
  chevron?: boolean;
  destructive?: boolean;
  loading?: boolean;
  disabled?: boolean;
  toggle?: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean };
}

export function Row({ title, subtitle, value, icon, leading, onPress, chevron, destructive, loading, disabled, toggle }: RowProps) {
  const content = (
    <>
      {leading}
      {icon && <Icon name={icon} size={22} color={colors.secondary} />}
      <View style={listStyles.rowText}>
        <Text style={[listStyles.rowTitle, destructive && { color: colors.danger }]} numberOfLines={2}>{title}</Text>
        {!!subtitle && <Text style={listStyles.rowSubtitle} numberOfLines={3}>{subtitle}</Text>}
      </View>
      {loading && <ActivityIndicator size="small" color={colors.muted} />}
      {!!value && <Text style={listStyles.rowValue} numberOfLines={1}>{value}</Text>}
      {toggle && (
        <Switch
          value={toggle.value}
          onValueChange={(next) => { tap(); toggle.onChange(next); }}
          disabled={toggle.disabled}
          trackColor={{ false: "#4a4a4a", true: colors.accent }}
          thumbColor="#ffffff"
          ios_backgroundColor="#4a4a4a"
        />
      )}
      {(chevron ?? Boolean(onPress && !toggle)) && <Icon name="chevron-forward" size={20} color={colors.muted} />}
    </>
  );
  if (!onPress) return <View style={[listStyles.row, disabled && listStyles.disabled]}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [listStyles.row, pressed && { backgroundColor: colors.pressed }, disabled && listStyles.disabled]}
    >
      {content}
    </Pressable>
  );
}

export function ScreenHeader({
  title,
  right,
  onBack,
  backIcon = "chevron-back",
}: {
  title?: string;
  right?: ReactNode;
  onBack?: () => void;
  backIcon?: IconName;
}) {
  const navigation = useNavigation();
  return (
    <View style={listStyles.header}>
      <CircleButton icon={backIcon} accessibilityLabel={backIcon === "close" ? "Close" : "Back"} onPress={onBack ?? (() => navigation.goBack())} />
      <Text style={listStyles.headerTitle} numberOfLines={1}>{title ?? ""}</Text>
      <View style={listStyles.headerRight}>{right}</View>
    </View>
  );
}

export function EmptyState({ title, body, icon }: { title: string; body?: string; icon?: IconName }) {
  return (
    <View style={listStyles.empty}>
      {icon && <Icon name={icon} size={36} color={colors.faint} />}
      <Text style={listStyles.emptyTitle}>{title}</Text>
      {!!body && <Text style={listStyles.emptyBody}>{body}</Text>}
    </View>
  );
}

export const listStyles = StyleSheet.create({
  group: { backgroundColor: colors.surface, borderRadius: 22, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff10" },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: 18 },
  sectionLabel: { color: colors.muted, fontSize: 14, marginTop: 6, marginBottom: 8, marginLeft: 18 },
  note: { color: colors.muted, fontSize: 13.5, lineHeight: 19, marginTop: 8, marginHorizontal: 18 },
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingVertical: 12 },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.text, fontSize: 17 },
  rowSubtitle: { color: colors.muted, fontSize: 13.5, lineHeight: 18, marginTop: 2 },
  rowValue: { color: colors.muted, fontSize: 17, maxWidth: 170 },
  disabled: { opacity: 0.5 },
  header: { minHeight: 74, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", gap: 12 },
  headerTitle: { flex: 1, color: colors.text, fontSize: 17, fontWeight: "600", textAlign: "center" },
  headerRight: { minWidth: 50, flexDirection: "row", justifyContent: "flex-end", gap: 10 },
  empty: { alignItems: "center", justifyContent: "center", padding: 32, gap: 10 },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: "600", textAlign: "center" },
  emptyBody: { color: colors.muted, fontSize: 15, lineHeight: 21, textAlign: "center" },
});
