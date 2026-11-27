import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError } from "../../api";
import { tap } from "../../components/Buttons";
import { Icon } from "../../components/Icon";
import { listStyles, Note, SectionLabel } from "../../components/List";
import { errorText, isAdmin, useApp, useSession } from "../../store";
import { PLAIN_NAMES, storageKey } from "../../stored-keys";
import { colors } from "../../theme";
import type { Session } from "../../types";

export const ADMIN_ONLY = "Sign in with your GMI key on this phone to change this.";

export function useClientOnly(): boolean {
  return useApp((state) => state.auth !== null && !isAdmin(state));
}

interface ResourceState<T> {
  data: T | undefined;
  error: string;
  forbidden: boolean;
  loading: boolean;
  refreshing: boolean;
}

export interface Resource<T> extends ResourceState<T> {
  reload: (pulled?: boolean) => Promise<void>;
  update: (change: (current: T) => T) => void;
}

export function useResource<T>(load: (session: Session) => Promise<T>, enabled = true): Resource<T> {
  const session = useSession();
  const [state, setState] = useState<ResourceState<T>>({ data: undefined, error: "", forbidden: false, loading: enabled, refreshing: false });
  const latest = useRef(load);
  const ticket = useRef(0);

  useEffect(() => {
    latest.current = load;
  });

  const reload = useCallback(async (pulled = false) => {
    if (!session) return;
    const mine = ++ticket.current;
    setState((current) => ({ ...current, loading: !pulled && current.data === undefined, refreshing: pulled, error: "" }));
    try {
      const data = await latest.current(session);
      if (mine === ticket.current) setState({ data, error: "", forbidden: false, loading: false, refreshing: false });
    } catch (cause) {
      if (mine !== ticket.current) return;
      setState((current) => ({
        ...current,
        error: errorText(cause),
        forbidden: cause instanceof ApiError && cause.status === 403,
        loading: false,
        refreshing: false,
      }));
    }
  }, [session]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  const update = useCallback((change: (current: T) => T) => {
    setState((current) => (current.data === undefined ? current : { ...current, data: change(current.data) }));
  }, []);

  return { ...state, reload, update };
}

export function confirm(title: string, message: string, action: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: action, style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

const TIME_ZONE_AUTO_KEY = storageKey(PLAIN_NAMES.timeZoneAuto);

export async function readTimeZoneAuto(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(TIME_ZONE_AUTO_KEY)) === "1";
  } catch {
    return false;
  }
}

export async function writeTimeZoneAuto(on: boolean): Promise<void> {
  await AsyncStorage.setItem(TIME_ZONE_AUTO_KEY, on ? "1" : "0").catch(() => undefined);
}

export function SettingsScroll({ children, refreshing, onRefresh }: { children: ReactNode; refreshing?: boolean; onRefresh?: () => void }) {
  return (
    <ScrollView
      contentContainerStyle={partStyles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing ?? false} onRefresh={onRefresh} tintColor={colors.muted} /> : undefined}
    >
      {children}
    </ScrollView>
  );
}

export function Section({ label, note, children }: { label?: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <View style={partStyles.section}>
      {!!label && <SectionLabel>{label}</SectionLabel>}
      {children}
      {!!note && <Note>{note}</Note>}
    </View>
  );
}

export function InlineError({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View style={partStyles.errorBox}>
      <Icon name="alert-circle-outline" size={18} color={colors.danger} />
      <Text style={partStyles.errorText}>{text}</Text>
    </View>
  );
}

export function Meter({ percent, tone = "normal" }: { percent: number; tone?: "normal" | "warn" | "danger" }) {
  const filled = Math.max(0, Math.min(100, percent));
  const color = tone === "danger" ? colors.danger : tone === "warn" ? colors.warning : colors.accent;
  return (
    <View style={partStyles.track}>
      <View style={{ flex: filled, backgroundColor: color, borderRadius: 4 }} />
      <View style={{ flex: 100 - filled }} />
    </View>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <View style={partStyles.segmented} accessibilityRole="tablist">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => {
              if (selected) return;
              tap();
              onChange(option.value);
            }}
            style={[partStyles.segment, selected && partStyles.segmentSelected]}
          >
            <Text style={[partStyles.segmentText, selected && partStyles.segmentTextSelected]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SearchField({ value, onChangeText, placeholder }: { value: string; onChangeText: (text: string) => void; placeholder: string }) {
  return (
    <View style={partStyles.search}>
      <Icon name="search" size={18} color={colors.muted} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        style={partStyles.searchInput}
      />
    </View>
  );
}

export function OptionRow({
  title,
  subtitle,
  selected,
  onPress,
  disabled,
}: {
  title: string;
  subtitle?: string;
  selected: boolean;
  onPress?: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      disabled={disabled || !onPress}
      onPress={onPress}
      style={({ pressed }) => [listStyles.row, pressed && { backgroundColor: colors.pressed }, disabled && listStyles.disabled]}
    >
      <View style={listStyles.rowText}>
        <Text style={listStyles.rowTitle}>{title}</Text>
        {!!subtitle && <Text style={listStyles.rowSubtitle}>{subtitle}</Text>}
      </View>
      {selected && <Icon name="checkmark" size={22} color={colors.accent} />}
    </Pressable>
  );
}

export const partStyles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 56 },
  section: { marginBottom: 24 },
  errorBox: { flexDirection: "row", gap: 8, alignItems: "flex-start", marginHorizontal: 18, marginTop: 8 },
  errorText: { flex: 1, color: colors.danger, fontSize: 14, lineHeight: 20 },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.raised, flexDirection: "row", overflow: "hidden" },
  segmented: { flexDirection: "row", backgroundColor: colors.surface, borderRadius: 14, padding: 3, marginBottom: 12 },
  segment: { flex: 1, paddingVertical: 9, borderRadius: 11, alignItems: "center" },
  segmentSelected: { backgroundColor: colors.raised },
  segmentText: { color: colors.muted, fontSize: 15, fontWeight: "600" },
  segmentTextSelected: { color: colors.text },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingHorizontal: 14,
    marginBottom: 18,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: 16, paddingVertical: 12 },
  card: { paddingHorizontal: 18, paddingVertical: 16, gap: 8 },
  bigNumber: { color: colors.text, fontSize: 34, fontWeight: "700" },
  caption: { color: colors.muted, fontSize: 14, lineHeight: 19 },
  mono: { fontVariant: ["tabular-nums"] },
});
