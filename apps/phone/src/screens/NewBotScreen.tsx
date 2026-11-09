import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { jsonInit, patchBot } from "../api";
import { Mascot } from "../components/Avatar";
import { Button, tap } from "../components/Buttons";
import { Group, Row, ScreenHeader, SectionLabel } from "../components/List";
import { Screen } from "../components/Screen";
import { MASCOT } from "../mascot-data.generated";
import type { ScreenProps } from "../navigation";
import { errorText, isAdmin, mergeBot, requireSession, useApp } from "../store";
import { colors, styles } from "../theme";
import type { Bot } from "../types";

interface Preset { id: string; name: string; description?: string }

const COLORS = Object.keys(MASCOT.colors);
const BODIES = Object.keys(MASCOT.bodies);

async function create(body: Record<string, unknown>): Promise<Bot> {
  const session = requireSession();
  const response = await fetch(`${session.origin}/api/bots`, jsonInit(session.token, "POST", body));
  const text = await response.text();
  if (!response.ok) {
    let message = text || `Could not create the bot (${response.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // not JSON
    }
    if (response.status === 403) message = "Making bots needs a full sign-in. Sign in on this phone with your GMI key.";
    throw new Error(message);
  }
  return (JSON.parse(text) as { bot: Bot }).bot;
}

export function NewBotScreen({ navigation }: ScreenProps<"NewBot">) {
  const admin = useApp(isAdmin);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [color, setColor] = useState(COLORS[Math.floor(Math.random() * 10)] ?? "green");
  const [body, setBody] = useState<string>(MASCOT.defaultBody);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [presets, setPresets] = useState<Preset[] | null>(null);

  useEffect(() => {
    if (!admin) return;
    const session = requireSession();
    let cancelled = false;
    void fetch(`${session.origin}/api/bot-presets`, jsonInit(session.token))
      .then((response) => (response.ok ? response.json() : { presets: [] }))
      .then((result: { presets?: Preset[] }) => { if (!cancelled) setPresets(result.presets ?? []); })
      .catch(() => { if (!cancelled) setPresets([]); });
    return () => { cancelled = true; };
  }, [admin]);

  const finish = async (bot: Bot, look: boolean) => {
    let made = bot;
    if (look) {
      try {
        made = await patchBot(requireSession(), bot.id, { color, mascotBody: body });
      } catch {
        made = bot;
      }
    }
    mergeBot({ ...bot, ...made, messages: bot.messages });
    navigation.goBack();
    navigation.navigate("Chat", { botId: made.id });
  };

  const submit = async () => {
    if (!name.trim() || busy) return;
    tap();
    setBusy("blank");
    setError("");
    try {
      const bot = await create({ name: name.trim(), ...(title.trim() ? { title: title.trim() } : {}) });
      await finish(bot, true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const fromPreset = async (preset: Preset) => {
    if (busy) return;
    tap();
    setBusy(preset.id);
    setError("");
    try {
      await finish(await create({ preset: preset.id }), false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen edges={["top", "left", "right", "bottom"]}>
      <ScreenHeader title="New bot" backIcon="close" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={newStyles.content} keyboardShouldPersistTaps="handled">
          <View style={newStyles.preview}>
            <Mascot color={color} body={body} size={120} />
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={newStyles.swatches}>
            {COLORS.map((option) => (
              <Pressable key={option} accessibilityRole="button" accessibilityLabel={option} onPress={() => { tap(); setColor(option); }} style={[newStyles.swatchRing, option === color && newStyles.swatchActive]}>
                <Mascot color={option} body="circle" size={30} />
              </Pressable>
            ))}
          </ScrollView>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={newStyles.swatches}>
            {BODIES.map((option) => (
              <Pressable key={option} accessibilityRole="button" accessibilityLabel={`${option} shape`} onPress={() => { tap(); setBody(option); }} style={[newStyles.bodyRing, option === body && newStyles.swatchActive]}>
                <Mascot color={color} body={option} size={40} />
              </Pressable>
            ))}
          </ScrollView>
          <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Name" placeholderTextColor={colors.muted} maxLength={80} autoFocus />
          <TextInput style={styles.input} value={title} onChangeText={setTitle} placeholder="What it does (optional)" placeholderTextColor={colors.muted} maxLength={120} />
          {!!error && <Text style={styles.error}>{error}</Text>}
          <Button label="Create bot" primary loading={busy === "blank"} disabled={!name.trim() || busy !== null} onPress={() => void submit()} />
          {admin && presets === null && <ActivityIndicator color={colors.muted} />}
          {admin && presets && presets.length > 0 && (
            <View>
              <SectionLabel>Start from a template</SectionLabel>
              <Group>
                {presets.map((preset) => (
                  <Row key={preset.id} title={preset.name} subtitle={preset.description} loading={busy === preset.id} disabled={busy !== null} onPress={() => void fromPreset(preset)} />
                ))}
              </Group>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const newStyles = StyleSheet.create({
  content: { padding: 20, gap: 14, paddingBottom: 40 },
  preview: { alignItems: "center", paddingVertical: 6 },
  swatches: { gap: 10, paddingVertical: 2, paddingHorizontal: 2 },
  swatchRing: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "transparent" },
  bodyRing: { width: 54, height: 54, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "transparent", backgroundColor: colors.surface },
  swatchActive: { borderColor: colors.text },
});
