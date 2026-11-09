import { useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, TextInput, View } from "react-native";
import { createLogin, deleteLogin, loadLogins, type LoginBots, type SavedLogin } from "../../api-settings";
import { BotAvatar } from "../../components/Avatar";
import { Button } from "../../components/Buttons";
import { Group, Note, Row, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useApp, useSession } from "../../store";
import { colors, styles } from "../../theme";
import type { Bot } from "../../types";
import { plural } from "./format";
import { ADMIN_ONLY, InlineError, Section, SettingsScroll, confirm, useClientOnly, useResource } from "./parts";

function botsLabel(access: LoginBots, bots: Bot[]): string {
  if (access === "all") return "All bots";
  const names = access.map((botId) => bots.find((bot) => bot.id === botId)?.name).filter((name): name is string => Boolean(name));
  if (names.length === 0) return "No bots";
  return names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

function loginSubtitle(login: SavedLogin, bots: Bot[]): string {
  return [
    login.username || "No username",
    botsLabel(login.bots, bots),
    login.hasTotp ? "2FA" : "",
    login.source === "1password" ? "From 1Password" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

interface Draft {
  site: string;
  username: string;
  password: string;
  totp: string;
  everyBot: boolean;
  botIds: string[];
}

const EMPTY_DRAFT: Draft = { site: "", username: "", password: "", totp: "", everyBot: true, botIds: [] };

function Field(props: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  secure?: boolean;
  keyboardType?: "default" | "url" | "email-address";
  textContentType?: "URL" | "username" | "password" | "none";
}) {
  return (
    <TextInput
      value={props.value}
      onChangeText={props.onChangeText}
      placeholder={props.placeholder}
      placeholderTextColor={colors.faint}
      secureTextEntry={props.secure}
      keyboardType={props.keyboardType ?? "default"}
      textContentType={props.textContentType ?? "none"}
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect={false}
      style={vaultStyles.input}
    />
  );
}

export function VaultScreen(_props: ScreenProps<"Vault">) {
  const session = useSession();
  const bots = useApp((state) => state.bots);
  const clientOnly = useClientOnly();
  const vault = useResource(loadLogins, !clientOnly);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [listError, setListError] = useState("");

  if (clientOnly || vault.forbidden) {
    return (
      <Screen>
        <ScreenHeader title="Vault" />
        <SettingsScroll>
          <Section note={ADMIN_ONLY}>
            <Group>
              <Row icon="key-outline" title="Saved logins" disabled />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const visibleBots = bots.filter((bot) => !bot.hidden);

  const save = async () => {
    if (!session) return;
    if (!draft.site.trim()) return setFormError("Enter the address of the login page, such as accounts.example.com.");
    if (!draft.password) return setFormError("Enter the password.");
    if (!draft.everyBot && draft.botIds.length === 0) return setFormError("Choose at least one bot.");
    setSaving(true);
    setFormError("");
    try {
      const login = await createLogin(session, {
        site: draft.site.trim(),
        username: draft.username.trim(),
        password: draft.password,
        ...(draft.totp.trim() ? { totp: draft.totp.trim() } : {}),
        bots: draft.everyBot ? "all" : draft.botIds,
      });
      vault.update((data) => ({ ...data, logins: [login, ...data.logins] }));
      setDraft(EMPTY_DRAFT);
      setAdding(false);
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (login: SavedLogin) => {
    if (!session || login.source === "1password") return;
    if (!(await confirm(`Delete the login for ${login.site}?`, "Your bots will no longer be able to sign in there with it.", "Delete"))) return;
    setRemoving(login.id);
    setListError("");
    try {
      await deleteLogin(session, login.id);
      vault.update((data) => ({ ...data, logins: data.logins.filter((item) => item.id !== login.id) }));
    } catch (cause) {
      setListError(errorText(cause));
    } finally {
      setRemoving(null);
    }
  };

  const cancel = () => {
    setDraft(EMPTY_DRAFT);
    setFormError("");
    setAdding(false);
  };

  const logins = [...(vault.data?.logins ?? [])].sort((a, b) => a.site.localeCompare(b.site));
  const onePassword = vault.data?.onePassword;

  return (
    <Screen>
      <ScreenHeader title="Vault" />
      <KeyboardAvoidingView style={vaultStyles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <SettingsScroll refreshing={vault.refreshing} onRefresh={() => void vault.reload(true)}>
          <Section
            label="Saved logins"
            note="Bots sign in with these without ever seeing the password. Passwords can be replaced, never read back."
          >
            {vault.loading ? (
              <Group>
                <Row title="Loading logins" loading />
              </Group>
            ) : logins.length > 0 ? (
              <Group>
                {logins.map((login) => (
                  <Row
                    key={login.id}
                    icon={login.source === "1password" ? "lock-closed-outline" : "key-outline"}
                    title={login.site}
                    subtitle={loginSubtitle(login, bots)}
                    loading={removing === login.id}
                    disabled={removing !== null && removing !== login.id}
                    chevron={false}
                    onPress={login.source === "1password" ? undefined : () => void remove(login)}
                  />
                ))}
              </Group>
            ) : (
              !vault.error && <Note>No logins saved yet.</Note>
            )}
            <InlineError text={listError || vault.error} />
          </Section>

          {onePassword?.connected && (
            <Section note={onePassword.error ?? "Change 1Password logins in 1Password itself."}>
              <Group>
                <Row icon="lock-closed-outline" title="1Password" value={onePassword.items === undefined ? "Connected" : plural(onePassword.items, "login")} />
              </Group>
            </Section>
          )}

          {adding ? (
            <Section label="New login">
              <Group>
                <View style={vaultStyles.form}>
                  <Field value={draft.site} onChangeText={(site) => change({ site })} placeholder="Website, like accounts.example.com" keyboardType="url" textContentType="URL" />
                  <Field value={draft.username} onChangeText={(username) => change({ username })} placeholder="Username or email" keyboardType="email-address" textContentType="username" />
                  <Field value={draft.password} onChangeText={(password) => change({ password })} placeholder="Password" secure textContentType="password" />
                  <Field value={draft.totp} onChangeText={(totp) => change({ totp })} placeholder="2FA setup key (optional)" secure />
                </View>
                <Row title="Every bot can use it" toggle={{ value: draft.everyBot, onChange: (everyBot) => change({ everyBot }) }} />
                {!draft.everyBot &&
                  visibleBots.map((bot) => (
                    <Row
                      key={bot.id}
                      leading={<BotAvatar bot={bot} session={session} size={28} />}
                      title={bot.name}
                      toggle={{
                        value: draft.botIds.includes(bot.id),
                        onChange: (on) => change({ botIds: on ? [...draft.botIds, bot.id] : draft.botIds.filter((botId) => botId !== bot.id) }),
                      }}
                    />
                  ))}
              </Group>
              <Note>The 2FA key is the setup key or otpauth:// address from the site's QR code. With it, bots fill in one-time codes too.</Note>
              <InlineError text={formError} />
              <View style={vaultStyles.actions}>
                <Button label="Cancel" style={vaultStyles.action} onPress={cancel} disabled={saving} />
                <Button label="Save login" primary style={vaultStyles.action} loading={saving} onPress={() => void save()} />
              </View>
            </Section>
          ) : (
            <Section>
              <Group>
                <Row icon="add-circle-outline" title="Add a login" onPress={() => setAdding(true)} />
              </Group>
            </Section>
          )}
        </SettingsScroll>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const vaultStyles = StyleSheet.create({
  flex: { flex: 1 },
  form: { padding: 14, gap: 10 },
  input: { ...styles.input, backgroundColor: colors.raised },
  actions: { flexDirection: "row", gap: 10, marginTop: 14 },
  action: { flex: 1 },
});
