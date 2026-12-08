import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { loadTimeZone, saveTimeZone } from "../../api";
import { loadProviderInstances } from "../../api-providers";
import { loadPlans, loadUsage } from "../../api-settings";
import { InitialAvatar } from "../../components/Avatar";
import { Group, Note, Row, ScreenHeader } from "../../components/List";
import { signedInCount } from "../../components/ProviderStatus";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { describeSignOuts, forcedSignOuts, type SignOutLog } from "../../sign-outs";
import { errorText, loadSignOuts, signOut, useApp, useSession } from "../../store";
import appConfig from "../../../app.json";
import { botUsage, deviceTimeZone, formatMoney, groupCost, sameTimeZone, sumUsage, usageHeadline } from "./format";
import { ADMIN_ONLY, InlineError, Section, SettingsScroll, confirm, readTimeZoneAuto, useClientOnly, useResource, writeTimeZoneAuto } from "./parts";

function serverHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function AccountScreen({ navigation }: ScreenProps<"Account">) {
  const session = useSession();
  const profile = useApp((state) => state.profile);
  const bots = useApp((state) => state.bots);
  const clientOnly = useClientOnly();
  const usage = useResource((current) => loadUsage(current, "bot"), !clientOnly);
  const plans = useResource(loadPlans, !clientOnly);
  const zone = useResource(loadTimeZone, false);
  const providers = useResource(loadProviderInstances, false);
  const [autoZone, setAutoZone] = useState(false);
  const [zoneError, setZoneError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [signOuts, setSignOuts] = useState<SignOutLog | null>(null);
  const syncedZone = useRef("");

  useFocusEffect(
    useCallback(() => {
      void loadSignOuts().then(setSignOuts).catch(() => undefined);
    }, []),
  );

  const reloadZone = zone.reload;
  useFocusEffect(
    useCallback(() => {
      void readTimeZoneAuto().then(setAutoZone);
      if (!clientOnly) void reloadZone();
    }, [clientOnly, reloadZone]),
  );

  const reloadProviders = providers.reload;
  useFocusEffect(
    useCallback(() => {
      if (!clientOnly) void reloadProviders();
    }, [clientOnly, reloadProviders]),
  );

  const updateZone = zone.update;
  const followPhone = useCallback(async () => {
    const device = deviceTimeZone();
    if (!session) return;
    syncedZone.current = device;
    try {
      const saved = await saveTimeZone(session, device);
      updateZone((current) => ({ ...current, timeZone: saved.timeZone }));
      setZoneError("");
    } catch (cause) {
      setZoneError(errorText(cause));
    }
  }, [session, updateZone]);

  useEffect(() => {
    const data = zone.data;
    if (!autoZone || !data?.adopts || clientOnly) return;
    const device = deviceTimeZone();
    if (sameTimeZone(data.timeZone, device) || syncedZone.current === device) return;
    void followPhone();
  }, [autoZone, zone.data, clientOnly, followPhone]);

  const toggleAutoZone = (on: boolean) => {
    setAutoZone(on);
    void writeTimeZoneAuto(on);
    if (on) syncedZone.current = "";
  };

  const usageValue = useMemo(() => {
    if (clientOnly) {
      const totals = sumUsage(bots.map(botUsage));
      return usageHeadline(totals.costUsd === null ? null : formatMoney(totals.costUsd), totals.input + totals.output);
    }
    const report = usage.data;
    if (report) {
      const headline = usageHeadline(groupCost(report.total, report.billing?.currency), report.total.input + report.total.output);
      if (headline) return headline;
    }
    const busiest = (plans.data ?? [])
      .filter((plan) => plan.ok && plan.weekly.available && plan.weekly.usedPercent !== null)
      .reduce<number | null>((most, plan) => Math.max(most ?? 0, plan.weekly.usedPercent ?? 0), null);
    return busiest === null ? "" : `${Math.round(busiest)}%`;
  }, [clientOnly, bots, usage.data, plans.data]);

  const host = session ? serverHost(session.origin) : "";
  const name = profile?.name || "You";

  const signOutNow = async () => {
    if (!(await confirm("Sign out of FluffyBot?", `To sign in to ${session?.serverName ?? "your server"} again you will need your GMI key or a pairing code.`, "Sign out"))) return;
    setSigningOut(true);
    await signOut();
  };

  return (
    <Screen>
      <ScreenHeader backIcon="close" />
      <SettingsScroll>
        <Section>
          <Group>
            <Row
              leading={<InitialAvatar name={profile?.name || session?.serverName || "FluffyBot"} size={44} />}
              title={name}
              subtitle={profile?.email || `${host} · FluffyBot`}
            />
            <Row
              icon="stats-chart"
              tint="#F7A85C"
              title="Usage"
              value={usageValue}
              loading={!usageValue && (usage.loading || plans.loading)}
              onPress={() => navigation.navigate("Usage")}
            />
            <Row
              icon="sparkles"
              tint="#F47FB1"
              title="AI providers"
              value={providers.data ? `${signedInCount(providers.data)} signed in` : ""}
              loading={!providers.data && providers.loading}
              disabled={clientOnly}
              onPress={() => navigation.navigate("Providers")}
            />
            <Row icon="key" tint="#EDC257" title="Vault" subtitle="Logins your bots can use" disabled={clientOnly} onPress={() => navigation.navigate("Vault")} />
          </Group>
        </Section>

        <Section>
          <Group>
            <Row icon="apps" tint="#3CC4E0" title="Connect apps" subtitle="Apps and plugins your bots can use" disabled={clientOnly} onPress={() => navigation.navigate("Apps")} />
          </Group>
        </Section>

        <Section label="Bots" note={clientOnly ? ADMIN_ONLY : undefined}>
          <Group>
            {zone.data?.adopts && (
              <Row
                title="Set Time Zone Automatically"
                subtitle="Your bots' computers follow this phone's time zone."
                toggle={{ value: autoZone, onChange: toggleAutoZone }}
              />
            )}
            <Row
              icon="time"
              title="Time Zone"
              value={zone.data?.timeZone ?? ""}
              loading={zone.loading}
              disabled={clientOnly}
              onPress={() => navigation.navigate("TimeZone")}
            />
            <Row icon="desktop" tint="#44C98A" title="Bot computers" disabled={clientOnly} onPress={() => navigation.navigate("Computers")} />
            <Row icon="phone-portrait" tint="#6AA2F5" title="Manage your devices" disabled={clientOnly} onPress={() => navigation.navigate("Devices")} />
          </Group>
          <InlineError text={zoneError} />
        </Section>

        <Section>
          <Group>
            <Row
              icon="pulse"
              tint="#8E8E93"
              title="Sign-outs on this phone"
              value={signOuts ? `${forcedSignOuts(signOuts)} forced` : ""}
              onPress={signOuts ? () => Alert.alert("Sign-outs on this phone", describeSignOuts(signOuts)) : undefined}
            />
            <Row icon="log-in" title="Sign out" destructive chevron={false} loading={signingOut} disabled={signingOut} onPress={() => void signOutNow()} />
          </Group>
          <Note>{`${session?.serverName ?? host}${host && session?.serverName !== host ? ` · ${host}` : ""} · FluffyBot ${appConfig.expo.version}`}</Note>
        </Section>
      </SettingsScroll>
    </Screen>
  );
}
