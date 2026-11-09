import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { saveProviderKey, testProviderKey, type KeyProvider, type KeyVerdict, type ProviderKeys, type TestableKey } from "../../api-providers";
import { InitialAvatar } from "../../components/Avatar";
import { Button } from "../../components/Buttons";
import { Row } from "../../components/List";
import { engineReady, keyForInstance } from "../../components/ProviderStatus";
import { errorText } from "../../store";
import { colors, styles } from "../../theme";
import type { InstanceInfo, Session } from "../../types";
import { confirm } from "./parts";

export interface KeyEntry {
  id: KeyProvider;
  name: string;
  purpose: string;
  placeholder: string;
  href: string;
  test?: TestableKey;
  note?: string;
}

export const KEY_ENTRIES: readonly KeyEntry[] = [
  {
    id: "openaiCompat",
    name: "GMI Cloud",
    purpose: "Open models on GMI Cloud's OpenAI-compatible API",
    placeholder: "Paste your GMI API key",
    href: "https://console.gmicloud.ai",
    test: "openaiCompat",
    note: "If OPENAI_COMPAT_API_KEY is set on the server's container, that key replaces the one saved here when the server restarts.",
  },
  { id: "anthropic", name: "Anthropic", purpose: "Claude with your Anthropic API key", placeholder: "sk-ant-…", href: "https://console.anthropic.com/settings/keys", test: "anthropic" },
  { id: "openai", name: "OpenAI", purpose: "GPT models with your OpenAI API key", placeholder: "sk-…", href: "https://platform.openai.com/api-keys", test: "openai" },
  { id: "openrouter", name: "OpenRouter", purpose: "Hundreds of models through one key", placeholder: "sk-or-v1-…", href: "https://openrouter.ai/keys", test: "openrouter" },
  { id: "xai", name: "xAI", purpose: "Grok models with your xAI API key", placeholder: "xai-…", href: "https://console.x.ai", test: "xai" },
  { id: "mistral", name: "Mistral", purpose: "Mistral models", placeholder: "Paste your Mistral API key", href: "https://console.mistral.ai/api-keys", test: "mistral" },
  { id: "cerebras", name: "Cerebras", purpose: "Very fast open models", placeholder: "csk-…", href: "https://cloud.cerebras.ai/", test: "cerebras" },
  { id: "groq", name: "Groq", purpose: "Very fast open models", placeholder: "gsk_…", href: "https://console.groq.com/keys", test: "groq" },
  { id: "greenference", name: "Greenference", purpose: "Open models", placeholder: "Paste your Greenference API key", href: "https://greenference.com/dashboard/tokens", test: "greenference" },
  { id: "meta", name: "Meta", purpose: "Muse and Llama models", placeholder: "LLM|…", href: "https://dev.meta.ai/docs/authentication", test: "meta" },
  { id: "deepseek", name: "DeepSeek", purpose: "The DeepSeek Harness engine", placeholder: "sk-…", href: "https://platform.deepseek.com/api_keys" },
];

export function keyEntriesFor(instances: readonly InstanceInfo[] | undefined, keys: ProviderKeys | undefined): KeyEntry[] {
  if (!instances) return [...KEY_ENTRIES];
  const used = new Set(instances.map((instance) => keyForInstance(instance.instanceId)));
  return KEY_ENTRIES.filter((entry) => used.has(entry.id) || keys?.[entry.id]?.configured);
}

function cleanKey(text: string): string {
  const trimmed = text.replace(/[​-‍﻿]/g, "").trim();
  const quoted = /^(["'`])(.*)\1$/s.exec(trimmed);
  return (quoted?.[2] ?? trimmed).trim();
}

function verdictText(verdict: KeyVerdict): string {
  if (!verdict.ok) {
    if (verdict.reason === "rejected") return "The provider rejected this key.";
    if (verdict.reason === "unreachable") return "Couldn't reach the provider. Check the address and your connection, then test again.";
    return `The provider answered unexpectedly (status ${verdict.status ?? "?"}).`;
  }
  if (verdict.check === "authentication") {
    return verdict.freeTier
      ? "Key works. Free account: bots will use free models."
      : "Key works. Chat was not tested.";
  }
  const models = verdict.models.slice(0, 3).join(", ");
  return models ? `Model list reachable (${models}). The key itself was not verified.` : "Model list reachable. The key itself was not verified.";
}

function urlHost(url: string | undefined): string {
  const match = url ? /^https?:\/\/([^/?#]+)/i.exec(url) : null;
  return match?.[1] ?? "";
}

function keySubtitle(entry: KeyEntry, keys: ProviderKeys | undefined, instances: readonly InstanceInfo[]): string {
  const engines = instances.filter((instance) => keyForInstance(instance.instanceId) === entry.id);
  const saved = keys?.[entry.id];
  if (saved?.configured) {
    const blocked = engines.find((instance) => !engineReady(instance));
    if (blocked && !engines.some(engineReady)) return blocked.snapshot.reason || "Saved, but not ready yet";
  }
  if (entry.id === "openaiCompat") {
    const host = urlHost(keys?.openaiCompat?.url);
    if (host) return `${entry.purpose} · ${host}`;
  }
  return entry.purpose;
}

interface KeyItemProps {
  session: Session | null;
  entry: KeyEntry;
  keys: ProviderKeys | undefined;
  instances: readonly InstanceInfo[];
  expanded: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onSaved: (keys: ProviderKeys) => void;
}

export function ProviderKeyItem({ session, entry, keys, instances, expanded, disabled, onToggle, onSaved }: KeyItemProps) {
  const saved = keys?.[entry.id];
  return (
    <View>
      <Row
        leading={<InitialAvatar name={entry.name} size={34} />}
        title={entry.name}
        subtitle={keySubtitle(entry, keys, instances)}
        value={saved?.configured ? `•••• ${saved.last4 ?? ""}`.trim() : "Add key"}
        chevron={false}
        disabled={disabled}
        onPress={onToggle}
      />
      {expanded && session && (
        <ProviderKeyEditor session={session} entry={entry} configured={saved?.configured === true} onSaved={onSaved} />
      )}
    </View>
  );
}

function ProviderKeyEditor({
  session,
  entry,
  configured,
  onSaved,
}: {
  session: Session;
  entry: KeyEntry;
  configured: boolean;
  onSaved: (keys: ProviderKeys) => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | "test" | null>(null);
  const [verdict, setVerdict] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState("");

  const test = async (provider: TestableKey) => {
    setBusy("test");
    setVerdict(null);
    try {
      const result = await testProviderKey(session, provider);
      setVerdict({ ok: result.ok, text: verdictText(result) });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    const key = cleanKey(value);
    if (!key || /\s/.test(key)) {
      setError("Paste the whole key, with no spaces.");
      return;
    }
    setBusy("save");
    setError("");
    setVerdict(null);
    try {
      onSaved(await saveProviderKey(session, entry.id, key, !configured));
      setValue("");
    } catch (cause) {
      setError(errorText(cause));
      setBusy(null);
      return;
    }
    if (entry.test) await test(entry.test);
    else setBusy(null);
  };

  const remove = async () => {
    if (!(await confirm(`Remove the ${entry.name} key?`, "Bots that use it stop working until you add a key again.", "Remove"))) return;
    setBusy("remove");
    setError("");
    setVerdict(null);
    try {
      onSaved(await saveProviderKey(session, entry.id, "", false));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={keyStyles.panel}>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={setValue}
        placeholder={configured ? "Paste a new key to replace it" : entry.placeholder}
        placeholderTextColor={colors.faint}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        textContentType="none"
        editable={busy === null}
        returnKeyType="done"
        onSubmitEditing={() => { if (value.trim()) void save(); }}
      />
      <View style={keyStyles.actions}>
        <Button label="Save" primary style={keyStyles.action} disabled={!value.trim() || busy !== null} loading={busy === "save"} onPress={() => void save()} />
        {configured && entry.test && (
          <Button label="Test" style={keyStyles.action} disabled={busy !== null} loading={busy === "test"} onPress={() => { if (entry.test) void test(entry.test); }} />
        )}
        {configured && <Button label="Remove" danger style={keyStyles.action} disabled={busy !== null} loading={busy === "remove"} onPress={() => void remove()} />}
      </View>
      {verdict && <Text style={[keyStyles.verdict, { color: verdict.ok ? colors.accent : colors.danger }]}>{verdict.text}</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}
      <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(entry.href).catch(() => undefined)}>
        <Text style={keyStyles.link}>{`Get a ${entry.name} key`}</Text>
      </Pressable>
      {!!entry.note && <Text style={keyStyles.note}>{entry.note}</Text>}
    </View>
  );
}

const keyStyles = StyleSheet.create({
  panel: { paddingHorizontal: 18, paddingBottom: 16, gap: 10 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1, paddingHorizontal: 10 },
  verdict: { fontSize: 14, lineHeight: 20 },
  link: { color: colors.accent, fontSize: 14, lineHeight: 20 },
  note: { color: colors.muted, fontSize: 13, lineHeight: 18 },
});
