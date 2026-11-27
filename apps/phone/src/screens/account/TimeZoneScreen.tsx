import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { loadTimeZone, saveTimeZone } from "../../api";
import { Icon } from "../../components/Icon";
import { Group, Note, Row, ScreenHeader, listStyles } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useSession } from "../../store";
import { colors } from "../../theme";
import { deviceTimeZone, sameTimeZone, zoneOffset } from "./format";
import { ADMIN_ONLY, InlineError, SearchField, Section, SettingsScroll, partStyles, readTimeZoneAuto, useClientOnly, useResource, writeTimeZoneAuto } from "./parts";

const COMMON_ZONES = [
  "UTC",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
];

function allZones(): string[] {
  const supported = typeof Intl.supportedValuesOf === "function" ? safeZones() : [];
  const zones = supported.length > 0 ? supported : COMMON_ZONES;
  return zones.includes("UTC") ? zones : ["UTC", ...zones];
}

function safeZones(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
}

function zoneTitle(zone: string): string {
  return zone.replace(/_/g, " ");
}

function ZoneRow({ zone, selected, first, last, onPress, disabled }: {
  zone: string;
  selected: boolean;
  first: boolean;
  last: boolean;
  onPress: () => void;
  disabled: boolean;
}) {
  return (
    <View style={[zoneStyles.item, first && zoneStyles.first, last && zoneStyles.last]}>
      {!first && <View style={listStyles.divider} />}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [listStyles.row, pressed && { backgroundColor: colors.pressed }]}
      >
        <View style={listStyles.rowText}>
          <Text style={listStyles.rowTitle} numberOfLines={1}>{zoneTitle(zone)}</Text>
          <Text style={listStyles.rowSubtitle}>{zoneOffset(zone)}</Text>
        </View>
        {selected && <Icon name="checkmark" size={22} color={colors.accent} />}
      </Pressable>
    </View>
  );
}

export function TimeZoneScreen(_props: ScreenProps<"TimeZone">) {
  const session = useSession();
  const clientOnly = useClientOnly();
  const zone = useResource(loadTimeZone, !clientOnly);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [auto, setAuto] = useState(false);
  const zones = useMemo(allZones, []);
  const device = deviceTimeZone();

  useEffect(() => {
    void readTimeZoneAuto().then(setAuto);
  }, []);

  const current = zone.data?.timeZone;
  const selected = useMemo(() => (current ? zones.find((item) => item === current) ?? zones.find((item) => sameTimeZone(item, current)) : undefined), [zones, current]);
  const needle = query.trim().toLowerCase().replace(/\s+/g, "_");
  const filtered = useMemo(() => (needle ? zones.filter((item) => item.toLowerCase().includes(needle)) : zones), [zones, needle]);

  if (clientOnly || zone.forbidden || (zone.data && !zone.data.adopts)) {
    return (
      <Screen>
        <ScreenHeader title="Time Zone" />
        <SettingsScroll>
          <Section
            note={clientOnly || zone.forbidden ? ADMIN_ONLY : "Your bots use this server's own clock. Only a FluffyBot Cloud home follows the time zone you pick."}
          >
            <Group>
              <Row title="Server time zone" value={zone.data?.timeZone ?? ""} />
              <Row title="This phone" value={device} />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  const choose = async (next: string) => {
    if (!session || saving || (zone.data && sameTimeZone(zone.data.timeZone, next))) return;
    setSaving(next);
    setError("");
    try {
      const saved = await saveTimeZone(session, next);
      zone.update((data) => ({ ...data, timeZone: saved.timeZone }));
      if (auto && !sameTimeZone(next, device)) {
        setAuto(false);
        void writeTimeZoneAuto(false);
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(null);
    }
  };


  const header = (
    <View>
      <Section note={auto ? "Set automatically from this phone. Picking another zone turns that off." : undefined}>
        <Group>
          <Row title="Current" value={current ?? ""} loading={zone.loading || (saving !== null && !needle)} />
          <Row
            title="Use this phone's time zone"
            subtitle={device}
            chevron={false}
            disabled={!current || sameTimeZone(current, device) || saving !== null}
            onPress={() => void choose(device)}
          />
        </Group>
        <InlineError text={error || zone.error} />
      </Section>
      <SearchField value={query} onChangeText={setQuery} placeholder="Search time zones" />
    </View>
  );

  return (
    <Screen>
      <ScreenHeader title="Time Zone" />
      <FlatList
        data={filtered}
        keyExtractor={(item) => item}
        ListHeaderComponent={header}
        ListEmptyComponent={<Note>{`No time zone matches "${query.trim()}".`}</Note>}
        contentContainerStyle={partStyles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={20}
        refreshControl={<RefreshControl refreshing={zone.refreshing} onRefresh={() => void zone.reload(true)} tintColor={colors.muted} />}
        renderItem={({ item, index }) => (
          <ZoneRow
            zone={item}
            selected={item === selected}
            first={index === 0}
            last={index === filtered.length - 1}
            disabled={saving !== null}
            onPress={() => void choose(item)}
          />
        )}
      />
    </Screen>
  );
}

const zoneStyles = StyleSheet.create({
  item: { backgroundColor: colors.surface, borderLeftWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  first: { borderTopLeftRadius: 22, borderTopRightRadius: 22, borderTopWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  last: { borderBottomLeftRadius: 22, borderBottomRightRadius: 22, borderBottomWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
});
