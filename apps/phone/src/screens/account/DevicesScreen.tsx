import * as Clipboard from "expo-clipboard";
import { useEffect, useMemo, useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { loadDevices, revokeDevice, type DeviceSession } from "../../api";
import { cancelPairing, createPairing, type PairingCode } from "../../api-settings";
import { Button, tap } from "../../components/Buttons";
import type { IconName } from "../../components/Icon";
import { Group, Note, Row, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useSession } from "../../store";
import { colors, fonts } from "../../theme";
import { countdown, relativeTime } from "./format";
import { ADMIN_ONLY, InlineError, Section, SettingsScroll, confirm, partStyles, useClientOnly, useResource } from "./parts";

function deviceIcon(label: string): IconName {
  if (/phone|ios|android|iphone/i.test(label)) return "phone-portrait-outline";
  if (/browser|web|chrome|safari|firefox/i.test(label)) return "globe-outline";
  return "laptop-outline";
}

function accessLabel(scopes: string[]): string {
  return scopes.includes("admin") ? "Full access" : "Chat only";
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function PairingCard({ pairing, onCancel, cancelling }: { pairing: PairingCode; onCancel: () => void; cancelling: boolean }) {
  const now = useNow(true);
  const [copied, setCopied] = useState(false);
  const remaining = pairing.expiresAt - now;
  const expired = remaining <= 0;

  const copy = async () => {
    await Clipboard.setStringAsync(pairing.code);
    tap();
    setCopied(true);
  };

  return (
    <View style={devicesStyles.pairing}>
      <Text style={partStyles.caption}>{`Enter this code on the other device to sign in to ${pairing.serverName}.`}</Text>
      <Text selectable numberOfLines={1} adjustsFontSizeToFit style={[devicesStyles.code, expired && devicesStyles.expired]} accessibilityLabel={`Pairing code ${pairing.code.split("").join(" ")}`}>
        {pairing.code}
      </Text>
      <Text style={[devicesStyles.expiry, expired && { color: colors.danger }]}>{expired ? "This code has expired." : `Expires in ${countdown(remaining)}`}</Text>
      {!!pairing.hint && !pairing.url && <Text style={partStyles.caption}>Open /pair on your server's address and type the code there.</Text>}
      {!expired && (
        <View style={devicesStyles.actions}>
          <Button label="Share" primary style={devicesStyles.action} onPress={() => void Share.share({ message: pairing.url ?? pairing.code })} />
          <Button label={copied ? "Copied" : "Copy code"} style={devicesStyles.action} onPress={() => void copy()} />
        </View>
      )}
      <Button label={expired ? "Dismiss" : "Cancel code"} danger={!expired} loading={cancelling} onPress={onCancel} />
    </View>
  );
}

export function DevicesScreen(_props: ScreenProps<"Devices">) {
  const session = useSession();
  const clientOnly = useClientOnly();
  const devices = useResource(loadDevices, !clientOnly);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState("");
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState("");

  const current = devices.data?.current ?? null;
  const sessions = useMemo(
    () => [...(devices.data?.sessions ?? [])].sort((a, b) => Number(b.id === current) - Number(a.id === current) || b.lastSeenAt - a.lastSeenAt),
    [devices.data, current],
  );

  const openPairing = async () => {
    if (!session) return;
    setPairingBusy(true);
    setPairingError("");
    try {
      setPairing(await createPairing(session));
    } catch (cause) {
      setPairingError(errorText(cause));
    } finally {
      setPairingBusy(false);
    }
  };

  const closePairing = async () => {
    if (!session || !pairing) return;
    if (pairing.expiresAt <= Date.now()) {
      setPairing(null);
      return;
    }
    setPairingBusy(true);
    try {
      await cancelPairing(session, pairing.id);
      setPairing(null);
    } catch (cause) {
      setPairingError(errorText(cause));
    } finally {
      setPairingBusy(false);
    }
  };

  const revoke = async (device: DeviceSession) => {
    if (!session || device.id === current) return;
    if (!(await confirm(`Sign out ${device.label}?`, "It will need a new pairing code to sign in again.", "Sign out"))) return;
    setRevoking(device.id);
    setRevokeError("");
    try {
      await revokeDevice(session, device.id);
      devices.update((data) => ({ ...data, sessions: data.sessions.filter((item) => item.id !== device.id) }));
    } catch (cause) {
      setRevokeError(errorText(cause));
    } finally {
      setRevoking(null);
    }
  };

  if (clientOnly || devices.forbidden) {
    return (
      <Screen>
        <ScreenHeader title="Devices" />
        <SettingsScroll>
          <Section note={ADMIN_ONLY}>
            <Group>
              <Row icon="phone-portrait-outline" title="Pair another device" disabled />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenHeader title="Devices" />
      <SettingsScroll refreshing={devices.refreshing} onRefresh={() => void devices.reload(true)}>
        <Section>
          <Group>
            {pairing ? (
              <PairingCard pairing={pairing} cancelling={pairingBusy} onCancel={() => void closePairing()} />
            ) : (
              <Row
                icon="qr-code-outline"
                title="Pair another device"
                subtitle="Show a one-time code to sign in on another phone or computer."
                loading={pairingBusy}
                disabled={pairingBusy}
                onPress={() => void openPairing()}
              />
            )}
          </Group>
          <InlineError text={pairingError} />
        </Section>

        <Section label="Signed in" note={sessions.length > 0 ? "Signing a device out ends its session right away." : undefined}>
          {devices.loading ? (
            <Group>
              <Row title="Loading devices" loading />
            </Group>
          ) : sessions.length > 0 ? (
            <Group>
              {sessions.map((device) => {
                const mine = device.id === current;
                const seen = mine ? "This phone" : `Active ${relativeTime(device.lastSeenAt)}`;
                return (
                  <Row
                    key={device.id}
                    icon={deviceIcon(device.label)}
                    title={device.label || "Unnamed device"}
                    subtitle={[seen, accessLabel(device.scopes), device.email].filter(Boolean).join(" · ")}
                    loading={revoking === device.id}
                    disabled={revoking !== null && revoking !== device.id}
                    chevron={false}
                    onPress={mine ? undefined : () => void revoke(device)}
                  />
                );
              })}
            </Group>
          ) : (
            !devices.error && <Note>No other devices are signed in.</Note>
          )}
          <InlineError text={revokeError || devices.error} />
        </Section>
      </SettingsScroll>
    </Screen>
  );
}

const devicesStyles = StyleSheet.create({
  pairing: { paddingHorizontal: 18, paddingVertical: 18, gap: 12 },
  code: { color: colors.text, fontFamily: fonts.mono, fontSize: 30, fontWeight: "700", letterSpacing: 1.5, textAlign: "center", marginVertical: 6 },
  expired: { color: colors.faint, textDecorationLine: "line-through" },
  expiry: { color: colors.muted, fontSize: 14, textAlign: "center" },
  actions: { flexDirection: "row", gap: 10 },
  action: { flex: 1 },
});
