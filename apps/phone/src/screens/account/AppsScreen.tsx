import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, AppState, Image, Linking, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError } from "../../api";
import {
  ACCOUNT_ALIAS_REQUIRED,
  PLUGIN_NAME,
  addPlugin,
  authorizeAppAccount,
  cancelPluginSignIn,
  completePluginSignIn,
  loadAppStatus,
  loadPluginSignIn,
  removePlugin,
  saveComposioKey,
  startPluginSignIn,
  testPlugin,
  type PluginSignIn,
} from "../../api-providers";
import {
  disconnectApp,
  loadAppCatalog,
  loadConnectedApps,
  loadPlugins,
  setPluginEnabled,
  type AppCard,
  type AppConnection,
  type PluginServer,
} from "../../api-settings";
import { InitialAvatar } from "../../components/Avatar";
import { Button } from "../../components/Buttons";
import { EmptyState, Group, Note, Row, ScreenHeader } from "../../components/List";
import { safeLink } from "../../components/ProviderStatus";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useApp, useSession } from "../../store";
import { colors, styles } from "../../theme";
import type { Bot, Session } from "../../types";
import { plural } from "./format";
import { ADMIN_ONLY, InlineError, SearchField, Section, SettingsScroll, confirm, useClientOnly, useResource } from "./parts";

const BROWSE_LIMIT = 24;
const SEARCH_LIMIT = 60;
const APP_POLL_MS = 5_000;
const APP_POLL_TRIES = 24;
const PLUGIN_POLL_MS = 2_000;
const COMPOSIO_DASHBOARD = "https://dashboard.composio.dev/~/project/settings/api-keys";
const SERVICE_UNAVAILABLE = "The connected-apps service is not reachable right now. Try again in a little while.";

function AppLogo({ card }: { card: AppCard }) {
  const [failed, setFailed] = useState(false);
  const uri = card.logo && /^https:\/\//i.test(card.logo) && !/\.svg(?:[?#]|$)/i.test(card.logo) ? card.logo : null;
  if (!uri || failed) return <InitialAvatar name={card.label} size={32} />;
  return <Image source={{ uri }} style={appsStyles.logo} onError={() => setFailed(true)} accessibilityIgnoresInvertColors />;
}

function isLinked(connection: AppConnection | undefined): boolean {
  return Boolean(connection?.connected || connection?.pending);
}

function matches(needle: string, ...fields: Array<string | undefined>): boolean {
  return !needle || fields.some((field) => field?.toLowerCase().includes(needle));
}

function pluginSubtitle(server: PluginServer, bots: Bot[]): string {
  const parts: string[] = [];
  if (server.managedBy) parts.push(`Blocked by ${server.managedBy}`);
  if (server.url) {
    try {
      parts.push(new URL(server.url).host);
    } catch {
      parts.push(server.url);
    }
  } else if (server.command) {
    parts.push(server.command.split(/[\\/]/).pop() ?? server.command);
  }
  if (server.bot) parts.push(`Only for ${bots.find((bot) => bot.id === server.bot)?.name ?? "one bot"}`);
  if (server.scope === "person") parts.push("Yours");
  return parts.join(" · ");
}

async function openSafely(url: string | null): Promise<void> {
  const link = safeLink(url);
  if (!link) throw new Error("The sign-in page address was not valid. Try again.");
  await Linking.openURL(link);
}

function ComposioSetup({ session, onSaved }: { session: Session; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async () => {
    const value = key.trim();
    if (!value) return;
    setSaving(true);
    setError("");
    try {
      await saveComposioKey(session, value);
      setKey("");
      onSaved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section label="Set up connected apps" note="If COMPOSIO_API_KEY is set on the server's container, it overrides a key saved here.">
      <Group>
        <View style={appsStyles.panel}>
          <Text style={appsStyles.body}>
            FluffyBot connects apps like Gmail and Slack through Composio. Create a free Composio account, then copy the project API key from Settings, Project Settings, API Keys. It starts with ak_; the key Composio For You shows (ck_) is a different one and will not work here.
          </Text>
          <Button label="Open Composio" onPress={() => void Linking.openURL(COMPOSIO_DASHBOARD).catch(() => undefined)} />
          <TextInput
            style={styles.input}
            value={key}
            onChangeText={setKey}
            placeholder="ak_…"
            placeholderTextColor={colors.faint}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            textContentType="none"
            editable={!saving}
            returnKeyType="done"
            onSubmitEditing={() => void save()}
          />
          <Button label="Save" primary disabled={!key.trim()} loading={saving} onPress={() => void save()} />
          <InlineError text={error} />
        </View>
      </Group>
    </Section>
  );
}

type PluginStep =
  | { kind: "form" }
  | { kind: "failed"; name: string; message: string }
  | { kind: "signIn"; name: string; auth: PluginSignIn };

function AddPlugin({
  session,
  onServers,
  onClose,
}: {
  session: Session;
  onServers: (servers: PluginServer[]) => void;
  onClose: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [authorization, setAuthorization] = useState("");
  const [callbackUrl, setCallbackUrl] = useState("");
  const [step, setStep] = useState<PluginStep>({ kind: "form" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const finish = useRef<(server: string) => Promise<void>>(async () => undefined);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const turnOn = async (server: string) => {
    const result = await testPlugin(session, server);
    if (!alive.current) return;
    if (result.ok) {
      onServers(await setPluginEnabled(session, server, true));
      onClose(`${server} is on, with ${plural(result.total ?? result.tools.length, "tool")}.`);
      return;
    }
    if (result.auth === "required") {
      const auth = await startPluginSignIn(session, server);
      if (!alive.current) return;
      setCallbackUrl("");
      setStep({ kind: "signIn", name: server, auth });
      await openSafely(auth.authorizationUrl);
      return;
    }
    setStep({ kind: "failed", name: server, message: result.error });
  };

  useEffect(() => {
    finish.current = turnOn;
  });

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      if (alive.current) setError(errorText(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const submit = () => run(async () => {
    const server = name.trim();
    const address = url.trim();
    if (!PLUGIN_NAME.test(server)) throw new Error("Use 1–32 lowercase letters, numbers, underscores or hyphens, starting with a letter.");
    if (!/^https?:\/\/\S+$/i.test(address)) throw new Error("Enter the server's full address, starting with https://.");
    onServers(await addPlugin(session, { name: server, url: address, ...(authorization.trim() ? { authorization: authorization.trim() } : {}) }));
    await turnOn(server);
  });

  const removeAndEdit = (server: string) => run(async () => {
    onServers(await removePlugin(session, server));
    setStep({ kind: "form" });
  });

  const cancelSignIn = (server: string, flowId: string) => run(async () => {
    await cancelPluginSignIn(session, server, flowId).catch(() => undefined);
    setStep({ kind: "failed", name: server, message: "Sign-in cancelled." });
  });

  const sendCallback = (server: string, flowId: string) => run(async () => {
    const auth = await completePluginSignIn(session, server, flowId, callbackUrl.trim());
    if (auth.phase === "succeeded") await turnOn(server);
    else setStep({ kind: "signIn", name: server, auth });
  });

  const signInFlow = step.kind === "signIn" && step.auth.phase === "waiting" ? step : null;
  useEffect(() => {
    if (!signInFlow) return;
    const { name: server, auth } = signInFlow;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const next = await loadPluginSignIn(session, server, auth.flowId);
        if (stopped) return;
        if (next.phase === "waiting") {
          timer = setTimeout(() => void tick(), PLUGIN_POLL_MS);
          return;
        }
        if (next.phase === "succeeded") {
          setBusy(true);
          await finish.current(server).catch((cause: unknown) => setError(errorText(cause)));
          if (alive.current) setBusy(false);
          return;
        }
        setStep({ kind: "signIn", name: server, auth: next });
      } catch (cause) {
        if (stopped) return;
        if (cause instanceof ApiError && cause.status === 404) {
          setStep({ kind: "failed", name: server, message: cause.message });
          return;
        }
        timer = setTimeout(() => void tick(), PLUGIN_POLL_MS);
      }
    };
    timer = setTimeout(() => void tick(), PLUGIN_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [signInFlow, session]);

  let body: ReactNode;
  if (step.kind === "signIn") {
    const { auth } = step;
    body = auth.phase === "waiting" ? (
      <>
        <Text style={appsStyles.body}>{`Sign in to ${step.name} in your browser. This updates by itself when you are done.`}</Text>
        <Button label="Open the sign-in page again" onPress={() => void run(() => openSafely(auth.authorizationUrl))} />
        <View style={appsStyles.line}>
          <ActivityIndicator size="small" color={colors.muted} />
          <Text style={styles.muted}>Waiting for you to finish in the browser…</Text>
        </View>
        {auth.pasteBack && (
          <>
            <Text style={styles.muted}>If the last page did not load, copy its full address and paste it here.</Text>
            <TextInput
              style={styles.input}
              value={callbackUrl}
              onChangeText={setCallbackUrl}
              placeholder="Page address"
              placeholderTextColor={colors.faint}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              keyboardType="url"
              editable={!busy}
            />
            <Button label="Send address" disabled={!callbackUrl.trim() || busy} onPress={() => void sendCallback(step.name, auth.flowId)} />
          </>
        )}
        <Button label="Cancel sign-in" disabled={busy} onPress={() => void cancelSignIn(step.name, auth.flowId)} />
      </>
    ) : (
      <>
        <Text style={appsStyles.body}>
          {auth.message || (auth.phase === "expired" ? "This sign-in expired." : auth.phase === "cancelled" ? "Sign-in cancelled." : "Sign-in could not be completed.")}
        </Text>
        <View style={appsStyles.actions}>
          <Button label="Keep it off" style={appsStyles.action} disabled={busy} onPress={() => onClose(`${step.name} was added and stays off.`)} />
          <Button label="Try again" primary style={appsStyles.action} loading={busy} onPress={() => void run(() => turnOn(step.name))} />
        </View>
      </>
    );
  } else if (step.kind === "failed") {
    body = (
      <>
        <Text style={appsStyles.body}>{`${step.name} was added, but it didn't answer: ${step.message} It stays off.`}</Text>
        <View style={appsStyles.actions}>
          <Button label="Keep it off" style={appsStyles.action} disabled={busy} onPress={() => onClose(`${step.name} was added and stays off.`)} />
          <Button label="Remove and edit" danger style={appsStyles.action} loading={busy} onPress={() => void removeAndEdit(step.name)} />
        </View>
      </>
    );
  } else {
    body = (
      <>
        <Text style={appsStyles.body}>Add a remote MCP server by its address. It is tested before it is turned on.</Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={(text) => setName(text.toLowerCase())}
          placeholder="Name, like linear"
          placeholderTextColor={colors.faint}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          maxLength={32}
          editable={!busy}
        />
        <TextInput
          style={styles.input}
          value={url}
          onChangeText={setUrl}
          placeholder="https://example.com/mcp"
          placeholderTextColor={colors.faint}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          keyboardType="url"
          editable={!busy}
        />
        <TextInput
          style={styles.input}
          value={authorization}
          onChangeText={setAuthorization}
          placeholder="Authorization header (optional)"
          placeholderTextColor={colors.faint}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          textContentType="none"
          editable={!busy}
        />
        <View style={appsStyles.actions}>
          <Button label="Cancel" style={appsStyles.action} disabled={busy} onPress={() => onClose("")} />
          <Button label="Add" primary style={appsStyles.action} disabled={!name.trim() || !url.trim()} loading={busy} onPress={() => void submit()} />
        </View>
      </>
    );
  }

  return (
    <Group style={appsStyles.formCard}>
      <View style={appsStyles.panel}>
        {body}
        <InlineError text={error} />
      </View>
    </Group>
  );
}

export function AppsScreen(_props: ScreenProps<"Apps">) {
  const session = useSession();
  const bots = useApp((state) => state.bots);
  const clientOnly = useClientOnly();
  const catalog = useResource(loadAppCatalog, !clientOnly);
  const connected = useResource(loadConnectedApps, !clientOnly);
  const plugins = useResource(loadPlugins, !clientOnly);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [appError, setAppError] = useState("");
  const [pluginError, setPluginError] = useState("");
  const [waiting, setWaiting] = useState<{ slug: string; label: string } | null>(null);
  const [waitNote, setWaitNote] = useState("");
  const [aliasFor, setAliasFor] = useState<AppCard | null>(null);
  const [alias, setAlias] = useState("");
  const [adding, setAdding] = useState(false);
  const [pluginNote, setPluginNote] = useState("");

  const reloadConnected = connected.reload;
  useEffect(() => {
    if (clientOnly) return;
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") void reloadConnected();
    });
    return () => subscription.remove();
  }, [clientOnly, reloadConnected]);

  const updateConnected = connected.update;
  useEffect(() => {
    if (!waiting || !session) return;
    const { slug, label } = waiting;
    let stopped = false;
    let checking = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      if (stopped || checking) return;
      checking = true;
      clearTimeout(timer);
      tries += 1;
      const service = await loadAppStatus(session, slug).then((status) => status.services[slug]).catch(() => undefined);
      checking = false;
      if (stopped) return;
      if (service?.connected) {
        updateConnected((data) => ({ ...data, services: { ...data.services, [slug]: service } }));
        setWaiting(null);
        return;
      }
      if (tries >= APP_POLL_TRIES) {
        setWaiting(null);
        setWaitNote(`${label} isn't connected yet. If you finished in the browser, pull down to check again.`);
        return;
      }
      timer = setTimeout(() => void check(), APP_POLL_MS);
    };
    timer = setTimeout(() => void check(), APP_POLL_MS);
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") void check();
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [waiting, session, updateConnected]);

  if (clientOnly || catalog.forbidden) {
    return (
      <Screen>
        <ScreenHeader title="Connect apps" />
        <SettingsScroll>
          <Section note={ADMIN_ONLY}>
            <Group>
              <Row icon="apps-outline" title="Apps" disabled />
              <Row icon="extension-puzzle-outline" title="Plugins" disabled />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  const needle = query.trim().toLowerCase();
  const services = connected.data?.services ?? {};
  const cards = catalog.data?.cards ?? [];
  const listed = new Set(cards.map((card) => card.slug));
  const unlisted: AppCard[] = Object.entries(services)
    .filter(([slug, connection]) => !listed.has(slug) && isLinked(connection))
    .map(([slug]) => ({ slug, label: slug, blurb: "", logo: null, domain: null }));
  const linked = [...cards.filter((card) => isLinked(services[card.slug])), ...unlisted]
    .filter((card) => matches(needle, card.label, card.blurb, card.slug, ...(card.categories ?? [])));
  const available = cards
    .filter((card) => !isLinked(services[card.slug]))
    .filter((card) => matches(needle, card.label, card.blurb, card.slug, ...(card.categories ?? [])));
  const shown = available.slice(0, needle ? SEARCH_LIMIT : BROWSE_LIMIT);
  const servers = (plugins.data ?? []).filter((server) => matches(needle, server.name, server.url, server.command));

  const connect = async (card: AppCard, accountAlias?: string) => {
    if (!session) return;
    setBusy(card.slug);
    setAppError("");
    setWaitNote("");
    try {
      const url = await authorizeAppAccount(session, card.slug, accountAlias);
      setAliasFor(null);
      setAlias("");
      await openSafely(url);
      setWaiting({ slug: card.slug, label: card.label });
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 400 && cause.message === ACCOUNT_ALIAS_REQUIRED) {
        setAliasFor(card);
        setAlias("");
      } else {
        setAppError(errorText(cause));
      }
    } finally {
      setBusy(null);
    }
  };

  const disconnectNow = async (card: AppCard) => {
    if (!session) return;
    setBusy(card.slug);
    setAppError("");
    try {
      await disconnectApp(session, card.slug);
      connected.update((data) => ({ ...data, services: Object.fromEntries(Object.entries(data.services).filter(([slug]) => slug !== card.slug)) }));
    } catch (cause) {
      setAppError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (card: AppCard) => {
    if (!(await confirm(`Disconnect ${card.label}?`, "Your bots lose access to it until you connect it again.", "Disconnect"))) return;
    await disconnectNow(card);
  };

  const manage = (card: AppCard) => {
    if (!listed.has(card.slug)) {
      void disconnect(card);
      return;
    }
    Alert.alert(card.label, "Disconnecting removes your bots' access until you connect it again.", [
      { text: "Add another account", onPress: () => { setAliasFor(card); setAlias(""); } },
      { text: "Disconnect", style: "destructive", onPress: () => void disconnectNow(card) },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const togglePlugin = async (server: PluginServer, enabled: boolean) => {
    if (!session) return;
    setPluginError("");
    setBusy(`plugin:${server.name}`);
    plugins.update((list) => list.map((item) => (item.name === server.name ? { ...item, enabled } : item)));
    try {
      const next = await setPluginEnabled(session, server.name, enabled);
      plugins.update(() => next);
    } catch (cause) {
      plugins.update((list) => list.map((item) => (item.name === server.name ? server : item)));
      setPluginError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const refresh = () => {
    void catalog.reload(true);
    void connected.reload(true);
    void plugins.reload(true);
  };

  const composioSaved = () => {
    void catalog.reload();
    void connected.reload();
  };

  const notConfigured = catalog.data && !catalog.data.configured;

  return (
    <Screen>
      <ScreenHeader title="Connect apps" />
      <SettingsScroll refreshing={catalog.refreshing || connected.refreshing || plugins.refreshing} onRefresh={refresh}>
        <SearchField value={query} onChangeText={setQuery} placeholder="Search apps" />

        {catalog.loading ? (
          <Section>
            <Group>
              <Row title="Loading apps" loading />
            </Group>
          </Section>
        ) : notConfigured && catalog.data?.setup === "needs-setup" && session ? (
          <ComposioSetup session={session} onSaved={composioSaved} />
        ) : notConfigured ? (
          <Section>
            <EmptyState icon="apps-outline" title="Connected apps are not set up on this server" body={SERVICE_UNAVAILABLE} />
          </Section>
        ) : (
          <>
            {waiting && (
              <Section note={`Connecting ${waiting.label}. This updates by itself when you come back.`}>
                <Group>
                  <Row
                    title={`Connecting ${waiting.label}`}
                    subtitle="Waiting for you to finish in the browser…"
                    loading
                    value="Cancel"
                    chevron={false}
                    onPress={() => setWaiting(null)}
                  />
                </Group>
              </Section>
            )}

            {aliasFor && (
              <Section label="Add an account">
                <Group>
                  <View style={appsStyles.panel}>
                    <Text style={appsStyles.body}>{`Name this ${aliasFor.label} account so it stays apart from the one already connected, like Work or Personal.`}</Text>
                    <TextInput
                      style={styles.input}
                      value={alias}
                      onChangeText={setAlias}
                      placeholder="Account name"
                      placeholderTextColor={colors.faint}
                      autoCorrect={false}
                      maxLength={64}
                      editable={busy === null}
                      returnKeyType="go"
                      onSubmitEditing={() => { if (alias.trim()) void connect(aliasFor, alias.trim()); }}
                    />
                    <View style={appsStyles.actions}>
                      <Button label="Cancel" style={appsStyles.action} disabled={busy !== null} onPress={() => setAliasFor(null)} />
                      <Button
                        label="Connect"
                        primary
                        style={appsStyles.action}
                        disabled={!alias.trim()}
                        loading={busy === aliasFor.slug}
                        onPress={() => void connect(aliasFor, alias.trim())}
                      />
                    </View>
                  </View>
                </Group>
              </Section>
            )}

            <Section
              label="Connected"
              note={connected.data?.inventoryComplete === false ? "Some connections could not be read. Pull down to try again." : undefined}
            >
              {linked.length > 0 ? (
                <Group>
                  {linked.map((card) => {
                    const connection = services[card.slug];
                    return (
                      <Row
                        key={card.slug}
                        leading={<AppLogo card={card} />}
                        title={card.label}
                        subtitle={card.blurb || undefined}
                        value={connection?.connected ? "Connected" : "Pending"}
                        loading={busy === card.slug}
                        disabled={busy !== null}
                        chevron={false}
                        onPress={() => manage(card)}
                      />
                    );
                  })}
                </Group>
              ) : (
                !connected.loading && <Note>{needle ? "No connected apps match." : "No apps connected yet."}</Note>
              )}
              {!!waitNote && <Note>{waitNote}</Note>}
              <InlineError text={connected.error} />
            </Section>

            <Section
              label={needle ? "Results" : "Apps"}
              note={available.length > shown.length ? `Search to find ${plural(available.length - shown.length, "more app")}.` : undefined}
            >
              {shown.length > 0 ? (
                <Group>
                  {shown.map((card) => (
                    <Row
                      key={card.slug}
                      leading={<AppLogo card={card} />}
                      title={card.label}
                      subtitle={card.blurb || undefined}
                      value="Connect"
                      loading={busy === card.slug}
                      disabled={busy !== null}
                      onPress={() => void connect(card)}
                    />
                  ))}
                </Group>
              ) : (
                <Note>{needle ? `No apps match "${query.trim()}".` : "Every app here is connected."}</Note>
              )}
              <InlineError text={appError || catalog.error} />
            </Section>
          </>
        )}

        <Section label="Plugins" note={pluginNote || undefined}>
          {plugins.loading ? (
            <Group>
              <Row title="Loading plugins" loading />
            </Group>
          ) : (
            <Group>
              {servers.map((server) => (
                <Row
                  key={server.name}
                  icon="extension-puzzle-outline"
                  title={server.name}
                  subtitle={pluginSubtitle(server, bots) || undefined}
                  toggle={{
                    value: server.enabled,
                    onChange: (on) => void togglePlugin(server, on),
                    disabled: busy === `plugin:${server.name}` || (Boolean(server.managedBy) && !server.enabled),
                  }}
                />
              ))}
              <Row
                icon={adding ? "close-circle-outline" : "add-circle-outline"}
                title={adding ? "Close" : "Add plugin"}
                subtitle={adding ? undefined : "Connect a remote MCP server by its address"}
                chevron={false}
                onPress={() => {
                  setAdding((open) => !open);
                  setPluginNote("");
                }}
              />
            </Group>
          )}
          {!!needle && !!plugins.data?.length && servers.length === 0 && <Note>No plugins match.</Note>}
          {adding && session && (
            <AddPlugin
              session={session}
              onServers={(next) => plugins.update(() => next)}
              onClose={(message) => {
                setAdding(false);
                setPluginNote(message);
              }}
            />
          )}
          <InlineError text={pluginError || plugins.error} />
        </Section>
      </SettingsScroll>
    </Screen>
  );
}

const appsStyles = StyleSheet.create({
  logo: { width: 32, height: 32, borderRadius: 8, backgroundColor: "#ffffff" },
  panel: { paddingHorizontal: 18, paddingVertical: 16, gap: 12 },
  body: { color: colors.text, fontSize: 15, lineHeight: 21 },
  line: { flexDirection: "row", alignItems: "center", gap: 9 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1, paddingHorizontal: 10 },
  formCard: { marginTop: 12 },
});
