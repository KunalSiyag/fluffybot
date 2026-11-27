import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Switch, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { colors } from "../theme";
import { CircleButton, tap } from "./Buttons";
import { Icon, type IconName } from "./Icon";
import { Appear, PressScale } from "./Motion";
import { FluffyAnimated, type FluffyMood } from "../mascot/Fluffy";

export function Group({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const items = Children.toArray(children).filter(isValidElement);
  return (
    <Appear style={[listStyles.group, style]}>
      {items.map((child, index) => (
        <Fragment key={child.key ?? index}>
          {index > 0 && <View style={listStyles.divider} />}
          {child}
        </Fragment>
      ))}
    </Appear>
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
  /** The colour of the icon and its chip; the accent when left out. */
  tint?: string;
  leading?: ReactNode;
  onPress?: () => void;
  chevron?: boolean;
  destructive?: boolean;
  loading?: boolean;
  disabled?: boolean;
  toggle?: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean };
}

export function Row({ title, subtitle, value, icon, tint = colors.accent, leading, onPress, chevron, destructive, loading, disabled, toggle }: RowProps) {
  const content = (
    <>
      {leading}
      {icon && (
        <View style={[listStyles.rowIcon, { backgroundColor: destructive ? colors.dangerSoft : `${tint}26` }]}>
          <Icon name={icon} size={19} color={destructive ? colors.danger : tint} />
        </View>
      )}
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
          trackColor={{ false: colors.pressed, true: colors.accentFill }}
          thumbColor="#ffffff"
          ios_backgroundColor={colors.pressed}
        />
      )}
      {(chevron ?? Boolean(onPress && !toggle)) && <Icon name="chevron-forward" size={20} color={colors.muted} />}
    </>
  );
  if (!onPress) return <View style={[listStyles.row, disabled && listStyles.disabled]}>{content}</View>;
  return (
    <PressScale
      scaleTo={0.985}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [listStyles.row, pressed && { backgroundColor: colors.pressed }, disabled && listStyles.disabled]}
    >
      {content}
    </PressScale>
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

export function EmptyState({ title, body, icon, mascot }: { title: string; body?: string; icon?: IconName; mascot?: FluffyMood }) {
  return (
    <Appear style={listStyles.empty}>
      {mascot ? <FluffyAnimated size={110} mood={mascot} /> : icon && <Icon name={icon} size={36} color={colors.faint} />}
      <Text style={listStyles.emptyTitle}>{title}</Text>
      {!!body && <Text style={listStyles.emptyBody}>{body}</Text>}
    </Appear>
  );
}

export const listStyles = StyleSheet.create({
  group: { backgroundColor: colors.surface, borderRadius: 22, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: 16 },
  sectionLabel: { color: colors.muted, fontSize: 12.5, fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase", marginTop: 6, marginBottom: 8, marginLeft: 18 },
  note: { color: colors.muted, fontSize: 13.5, lineHeight: 19, marginTop: 8, marginHorizontal: 18 },
  row: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 11 },
  rowIcon: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.text, fontSize: 16.5, letterSpacing: -0.1 },
  rowSubtitle: { color: colors.muted, fontSize: 13.5, lineHeight: 18, marginTop: 2 },
  rowValue: { color: colors.muted, fontSize: 16, maxWidth: 170 },
  disabled: { opacity: 0.5 },
  header: { minHeight: 74, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", gap: 12 },
  headerTitle: { flex: 1, color: colors.text, fontSize: 17, fontWeight: "700", letterSpacing: -0.2, textAlign: "center" },
  headerRight: { minWidth: 50, flexDirection: "row", justifyContent: "flex-end", gap: 10 },
  empty: { alignItems: "center", justifyContent: "center", padding: 32, gap: 10 },
  emptyTitle: { color: colors.text, fontSize: 19, fontWeight: "700", letterSpacing: -0.2, textAlign: "center" },
  emptyBody: { color: colors.muted, fontSize: 15, lineHeight: 21, textAlign: "center" },
});
