import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { jsonInit, patchBot, patchBotProfile } from "../api";
import { Button, tap } from "../components/Buttons";
import { Group, Note, Row, ScreenHeader, SectionLabel } from "../components/List";
import { Screen } from "../components/Screen";
import { KeyboardAvoid } from "../components/KeyboardAvoid";
import { FluffyAnimated, FluffyStill, type FluffyMood } from "../mascot/Fluffy";
import { FLUFFY_COLORS } from "../mascot/fluffy.generated";

const BOT_COLOR_IDS = Object.keys(FLUFFY_COLORS);
import type { ScreenProps } from "../navigation";
import { errorText, isAdmin, mergeBot, requireSession, useApp } from "../store";
import { colors, styles } from "../theme";
import type { Bot } from "../types";

interface Preset { id: string; name: string; description?: string }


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
  const [instructions, setInstructions] = useState("");
  const [color, setColor] = useState(() => BOT_COLOR_IDS[Math.floor(Math.random() * BOT_COLOR_IDS.length)] ?? "chrome");
  const [mood, setMood] = useState<FluffyMood>("idle");
  const cheer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [presets, setPresets] = useState<Preset[] | null>(null);

  useEffect(() => () => { if (cheer.current) clearTimeout(cheer.current); }, []);

  const pickColor = (option: string) => {
    tap();
    setColor(option);
    setMood("happy");
    if (cheer.current) clearTimeout(cheer.current);
    cheer.current = setTimeout(() => setMood("idle"), 1500);
  };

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
        made = await patchBot(requireSession(), bot.id, { color });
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
      let bot = await create({ name: name.trim() });
      if (instructions.trim()) {
        try {
          bot = { ...bot, ...(await patchBotProfile(requireSession(), bot.id, { soul: instructions.trim() })), messages: bot.messages };
        } catch (cause) {
          Alert.alert(`${bot.name} was created without its instructions`, `${errorText(cause)}\n\nAdd them from the bot's page, under Instructions.`);
        }
      }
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
      <KeyboardAvoid>
        <ScrollView contentContainerStyle={newStyles.content} keyboardShouldPersistTaps="handled">
          <View style={newStyles.preview}>
            <FluffyAnimated size={132} color={color} mood={busy === "blank" ? "working" : mood} onPress={() => undefined} accessibilityLabel="Your new bot" />
            <Text style={newStyles.previewName} numberOfLines={1}>{name.trim() || "Your new bot"}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={newStyles.swatches}>
            {BOT_COLOR_IDS.map((option) => (
              <Pressable key={option} accessibilityRole="button" accessibilityLabel={option} accessibilityState={{ selected: option === color }} onPress={() => pickColor(option)} style={[newStyles.swatchRing, option === color && newStyles.swatchActive]}>
                <FluffyStill color={option} size={38} />
              </Pressable>
            ))}
          </ScrollView>
          <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Name" placeholderTextColor={colors.muted} maxLength={80} autoFocus />
          <TextInput
            style={[styles.input, newStyles.instructions]}
            value={instructions}
            onChangeText={setInstructions}
            placeholder="Instructions (optional): what it is for and how it should work"
            placeholderTextColor={colors.muted}
            multiline
            textAlignVertical="top"
          />
          <Note>You can change these later on the bot's page. The bot also updates them as you chat with it.</Note>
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
      </KeyboardAvoid>
    </Screen>
  );
}

const newStyles = StyleSheet.create({
  content: { padding: 20, gap: 14, paddingBottom: 40 },
  instructions: { minHeight: 120, paddingTop: 14, lineHeight: 22 },
  preview: { alignItems: "center", paddingTop: 6, gap: 4 },
  previewName: { color: colors.secondary, fontSize: 15, fontWeight: "500" },
  swatches: { gap: 10, paddingVertical: 2, paddingHorizontal: 2 },
  swatchRing: { width: 52, height: 52, borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "transparent", backgroundColor: colors.surface },
  swatchActive: { borderColor: colors.text },
});
