import { useEffect, useState } from "react";
import { AppState, Image, Linking, StyleSheet } from "react-native";
import {
  authorizeApp,
  disconnectApp,
  loadAppCatalog,
  loadConnectedApps,
  loadPlugins,
  setPluginEnabled,
  type AppCard,
  type AppConnection,
  type AppSetup,
  type PluginServer,
} from "../../api-settings";
import { InitialAvatar } from "../../components/Avatar";
import { EmptyState, Group, Note, Row, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useApp, useSession } from "../../store";
import type { Bot } from "../../types";
import { plural } from "./format";
import { ADMIN_ONLY, InlineError, SearchField, Section, SettingsScroll, confirm, useClientOnly, useResource } from "./parts";

const BROWSE_LIMIT = 24;
const SEARCH_LIMIT = 60;

const SETUP_HELP: Record<AppSetup, string> = {
  ready: "",
  "needs-setup": "Add a Composio key in Dotbox on your computer to let your bots use apps like Gmail, Slack and GitHub.",
  "service-unavailable": "The connected-apps service is not reachable right now. Try again in a little while.",
};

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

  const reloadConnected = connected.reload;
  useEffect(() => {
    if (clientOnly) return;
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") void reloadConnected();
    });
    return () => subscription.remove();
  }, [clientOnly, reloadConnected]);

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

  const connect = async (card: AppCard) => {
    if (!session) return;
    setBusy(card.slug);
    setAppError("");
    try {
      await Linking.openURL(await authorizeApp(session, card.slug));
    } catch (cause) {
      setAppError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (card: AppCard) => {
    if (!session) return;
    if (!(await confirm(`Disconnect ${card.label}?`, "Your bots lose access to it until you connect it again.", "Disconnect"))) return;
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
        ) : notConfigured ? (
          <Section>
            <EmptyState icon="apps-outline" title="Connected apps are not set up on this server" body={SETUP_HELP[catalog.data?.setup ?? "needs-setup"]} />
          </Section>
        ) : (
          <>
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
                        onPress={() => void disconnect(card)}
                      />
                    );
                  })}
                </Group>
              ) : (
                !connected.loading && <Note>{needle ? "No connected apps match." : "No apps connected yet."}</Note>
              )}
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

        <Section label="Plugins" note={plugins.data && plugins.data.length === 0 ? "No plugins yet. Add MCP servers in Dotbox on your computer." : undefined}>
          {plugins.loading ? (
            <Group>
              <Row title="Loading plugins" loading />
            </Group>
          ) : servers.length > 0 ? (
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
            </Group>
          ) : (
            !!needle && !!plugins.data?.length && <Note>No plugins match.</Note>
          )}
          <InlineError text={pluginError || plugins.error} />
        </Section>
      </SettingsScroll>
    </Screen>
  );
}

const appsStyles = StyleSheet.create({
  logo: { width: 32, height: 32, borderRadius: 8, backgroundColor: "#ffffff" },
});
