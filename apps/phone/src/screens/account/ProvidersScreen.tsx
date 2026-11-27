import { useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, StyleSheet, Text, View } from "react-native";
import {
  checkProvider,
  installProvider,
  loadProviderInstances,
  loadProviderKeys,
  signOutProvider,
  type KeyProvider,
  type ProviderKeys,
} from "../../api-providers";
import { InitialAvatar } from "../../components/Avatar";
import { Button } from "../../components/Buttons";
import { Group, Row, ScreenHeader } from "../../components/List";
import { ProviderSignIn, signInDescription } from "../../components/ProviderSignIn";
import {
  engineReady,
  installsOnServer,
  notInstalled,
  phoneSignInMethod,
  providerEntries,
  providerStatus,
  signedInAs,
  type ProviderEntry,
} from "../../components/ProviderStatus";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useSession } from "../../store";
import { colors, styles } from "../../theme";
import type { InstanceInfo, Session } from "../../types";
import { ADMIN_ONLY, InlineError, Section, SettingsScroll, confirm, useClientOnly, useResource } from "./parts";
import { KEY_ENTRIES, ProviderKeyItem, keyEntriesFor } from "./ProviderKeys";

function actionLabel(entry: ProviderEntry): string {
  const { instance } = entry;
  if (instance.readOnly) return "";
  if (engineReady(instance)) return "Manage";
  if (installsOnServer(instance)) return "Install";
  if (instance.snapshot.state === "available" && phoneSignInMethod(entry.signIn)) return "Sign in";
  return "";
}

function hasPanel(entry: ProviderEntry): boolean {
  const { instance } = entry;
  if (instance.readOnly) return false;
  if (engineReady(instance)) return true;
  if (notInstalled(instance)) return true;
  return instance.snapshot.state === "available" && Boolean(instance.authentication);
}

function otherStatus(instance: InstanceInfo): string {
  const status = providerStatus(instance);
  if (status.ready || notInstalled(instance) || instance.snapshot.state === "unavailable" || instance.authentication) return status.text;
  return "Sign in on the server with its command";
}

interface PanelProps {
  session: Session;
  entry: ProviderEntry;
  onInstances: (instances: InstanceInfo[]) => void;
  onRefresh: () => void;
  onUseKey: (key: KeyProvider) => void;
}

function ProviderPanel({ session, entry, onInstances, onRefresh, onUseKey }: PanelProps) {
  const { instance, signIn } = entry;
  const [busy, setBusy] = useState<"test" | "signOut" | "install" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState("");

  const run = async (kind: NonNullable<typeof busy>, action: () => Promise<void>) => {
    setBusy(kind);
    setError("");
    setResult(null);
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const test = () => run("test", async () => {
    const check = await checkProvider(session, instance.instanceId);
    if (check.ok === true) setResult({ ok: true, text: `${entry.title} answered. It's working.` });
    else if (check.ok === false) setResult({ ok: false, text: check.error });
    else setResult({ ok: true, text: "This engine can't be tested from here." });
  });

  const signOut = async () => {
    if (!(await confirm(`Sign out of ${entry.title}?`, "Bots that use it stop working until you sign in again.", "Sign out"))) return;
    await run("signOut", async () => onInstances(await signOutProvider(session, instance.instanceId)));
  };

  const install = () => run("install", async () => {
    const installed = await installProvider(session, instance.instanceId);
    onInstances(installed.instances);
    const after = installed.instances.find((candidate) => candidate.instanceId === instance.instanceId);
    if (after?.snapshot.state !== "available") {
      throw new Error(`Installed, but ${entry.title} still isn't ready: ${after?.snapshot.reason || "no reason was given"}.`);
    }
    setResult({ ok: true, text: `${entry.title} is installed.` });
  });

  let body: ReactNode;
  if (engineReady(instance)) {
    const account = signedInAs(instance);
    const canSignOut = instance.authentication?.signOut === true && instance.snapshot.authenticated === true && instance.snapshot.account?.method !== "api-key";
    body = (
      <>
        {!!account && <Text style={styles.muted}>{`Signed in as ${account}`}</Text>}
        <View style={panelStyles.actions}>
          <Button label="Test" style={panelStyles.action} disabled={busy !== null} loading={busy === "test"} onPress={() => void test()} />
          {canSignOut && (
            <Button label="Sign out" danger style={panelStyles.action} disabled={busy !== null} loading={busy === "signOut"} onPress={() => void signOut()} />
          )}
        </View>
        {busy === "test" && <Text style={panelStyles.faint}>Asking it a short question. This can take up to 90 seconds.</Text>}
      </>
    );
  } else if (notInstalled(instance)) {
    body = instance.driverKind === "grokAgent" ? (
      <>
        <Text style={styles.muted}>Grok with your grok.com subscription can't be installed on this server. Use an xAI API key instead.</Text>
        <Button label="Add xAI key" primary onPress={() => onUseKey("xai")} />
      </>
    ) : installsOnServer(instance) ? (
      <>
        <Text style={styles.muted}>{`Install ${entry.title} on your FluffyBot server, then sign in here.`}</Text>
        <Button label={`Install ${entry.title}`} primary disabled={busy !== null} loading={busy === "install"} onPress={() => void install()} />
        {busy === "install" && <Text style={panelStyles.faint}>Installing can take a few minutes.</Text>}
      </>
    ) : (
      <>
        <Text style={styles.muted}>Install it on the computer running FluffyBot with its own installer, then pull down to refresh.</Text>
        {!!instance.install?.docsUrl && (
          <Button label="Open install guide" onPress={() => { if (instance.install?.docsUrl) void Linking.openURL(instance.install.docsUrl).catch(() => undefined); }} />
        )}
      </>
    );
  } else if (signIn && phoneSignInMethod(signIn)) {
    body = (
      <>
        <Text style={styles.muted}>{signInDescription(signIn)}</Text>
        <ProviderSignIn key={signIn.instanceId} session={session} instance={signIn} onSignedIn={onRefresh} />
      </>
    );
  } else if (instance.authentication?.method === "browser-pkce") {
    body = <Text style={styles.muted}>Continue with ChatGPT on the computer running FluffyBot. From a phone, sign in to Codex instead.</Text>;
  } else {
    body = <Text style={styles.muted}>{instance.snapshot.authenticationUnavailableReason || instance.snapshot.reason || "Sign in on the server with its command."}</Text>;
  }

  return (
    <View style={panelStyles.panel}>
      {body}
      {result && <Text style={[panelStyles.result, { color: result.ok ? colors.accent : colors.danger }]}>{result.text}</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function ProviderItem({
  entry,
  expanded,
  onToggle,
  children,
  subtitle,
}: {
  entry: ProviderEntry;
  expanded: boolean;
  onToggle?: () => void;
  children?: ReactNode;
  subtitle: string;
}) {
  return (
    <View>
      <Row
        leading={<InitialAvatar name={entry.title} size={34} />}
        title={entry.title}
        subtitle={subtitle}
        value={actionLabel(entry)}
        chevron={false}
        onPress={onToggle}
      />
      {expanded && children}
    </View>
  );
}

export function ProvidersScreen(_props: ScreenProps<"Providers">) {
  const session = useSession();
  const clientOnly = useClientOnly();
  const fresh = useRef(false);
  const instances = useResource((current) => loadProviderInstances(current, fresh.current), !clientOnly);
  const keys = useResource(loadProviderKeys, !clientOnly);
  const [open, setOpen] = useState<string | null>(null);

  if (clientOnly || instances.forbidden) {
    return (
      <Screen>
        <ScreenHeader title="AI providers" />
        <SettingsScroll>
          <Section note={ADMIN_ONLY}>
            <Group>
              <Row icon="person-circle-outline" title="Sign in with your plan" disabled />
              <Row icon="key-outline" title="API keys" disabled />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  const list = instances.data ?? [];
  const entries = providerEntries(list);
  const plans = entries.filter((entry) => entry.group === "plan");
  const others = entries.filter((entry) => entry.group === "other");
  const keyEntries = keyEntriesFor(instances.data, keys.data);

  const refresh = () => {
    fresh.current = true;
    void instances.reload(true);
    fresh.current = false;
    void keys.reload(true);
  };

  const reloadInstances = () => {
    fresh.current = true;
    void instances.reload();
    fresh.current = false;
  };

  const setInstances = (next: InstanceInfo[]) => instances.update(() => next);
  const toggle = (key: string) => setOpen((current) => (current === key ? null : key));

  const keysSaved = (next: ProviderKeys) => {
    keys.update(() => next);
    reloadInstances();
  };

  const panelFor = (entry: ProviderEntry) =>
    session && (
      <ProviderPanel
        session={session}
        entry={entry}
        onInstances={setInstances}
        onRefresh={reloadInstances}
        onUseKey={(key) => setOpen(`key:${key}`)}
      />
    );

  return (
    <Screen>
      <ScreenHeader title="AI providers" />
      <SettingsScroll refreshing={instances.refreshing || keys.refreshing} onRefresh={refresh}>
        {instances.loading && (
          <View style={panelStyles.loading}>
            <ActivityIndicator color={colors.muted} />
          </View>
        )}

        {plans.length > 0 && (
          <Section label="Sign in with your plan" note="Your bots use your own subscriptions. Sign-ins stay on your FluffyBot server.">
            <Group>
              {plans.map((entry) => (
                <ProviderItem
                  key={entry.key}
                  entry={entry}
                  subtitle={providerStatus(entry.instance).text}
                  expanded={open === entry.key}
                  onToggle={hasPanel(entry) ? () => toggle(entry.key) : undefined}
                >
                  {panelFor(entry)}
                </ProviderItem>
              ))}
            </Group>
          </Section>
        )}

        {!instances.loading && (
          <Section label="API keys" note="Keys are saved on your FluffyBot server and never shown again.">
            <Group>
              {(keyEntries.length ? keyEntries : KEY_ENTRIES).map((entry) => (
                <ProviderKeyItem
                  key={entry.id}
                  session={session}
                  entry={entry}
                  keys={keys.data}
                  instances={list}
                  expanded={open === `key:${entry.id}`}
                  disabled={!keys.data}
                  onToggle={() => toggle(`key:${entry.id}`)}
                  onSaved={keysSaved}
                />
              ))}
            </Group>
            <InlineError text={keys.error} />
          </Section>
        )}

        {others.length > 0 && (
          <Section label="Other">
            <Group>
              {others.map((entry) => (
                <ProviderItem
                  key={entry.key}
                  entry={entry}
                  subtitle={otherStatus(entry.instance)}
                  expanded={open === entry.key}
                  onToggle={hasPanel(entry) ? () => toggle(entry.key) : undefined}
                >
                  {panelFor(entry)}
                </ProviderItem>
              ))}
            </Group>
          </Section>
        )}

        <InlineError text={instances.error} />
      </SettingsScroll>
    </Screen>
  );
}

const panelStyles = StyleSheet.create({
  panel: { paddingHorizontal: 18, paddingBottom: 16, gap: 12 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1, paddingHorizontal: 10 },
  faint: { color: colors.muted, fontSize: 12.5, lineHeight: 17 },
  result: { fontSize: 14, lineHeight: 20 },
  loading: { paddingVertical: 32 },
});
