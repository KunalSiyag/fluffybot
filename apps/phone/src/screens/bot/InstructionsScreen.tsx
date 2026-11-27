import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, TextInput } from "react-native";
import { patchBotProfile } from "../../api";
import { Button } from "../../components/Buttons";
import { EmptyState, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, mergeBot, useApp, useBot, useSession } from "../../store";
import { colors, styles } from "../../theme";
import { InlineError, Section, SettingsScroll } from "../account/parts";

/** The first lines of a bot's instructions, short enough for a row. */
export function instructionsPreview(soul: string | undefined): string | undefined {
  const text = (soul ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(" ");
  if (!text) return undefined;
  return text.length > 140 ? `${text.slice(0, 140).trimEnd()}…` : text;
}

export function InstructionsScreen({ route, navigation }: ScreenProps<"Instructions">) {
  const { botId } = route.params;
  const bot = useBot(botId);
  const botsLoading = useApp((state) => state.botsLoading);
  const session = useSession();
  const saved = bot?.soul ?? "";
  const [base, setBase] = useState(saved);
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // The bot refines its own instructions mid-chat; an untouched editor follows it, an edited one keeps the person's text.
  useEffect(() => {
    if (saved === base) return;
    if (draft === base) setDraft(saved);
    setBase(saved);
  }, [saved, base, draft]);

  if (!bot || !session) {
    return (
      <Screen>
        <ScreenHeader title="Instructions" />
        {botsLoading ? <ActivityIndicator style={instructionStyles.loading} color={colors.muted} /> : <EmptyState icon="alert-circle-outline" title="This bot is no longer here" />}
      </Screen>
    );
  }

  const changed = draft.trim() !== saved.trim();

  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    setError("");
    try {
      mergeBot(await patchBotProfile(session, bot.id, { soul: draft.trim() }));
      navigation.goBack();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen edges={["top", "left", "right", "bottom"]}>
      <ScreenHeader title="Instructions" />
      <KeyboardAvoidingView style={instructionStyles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <SettingsScroll>
          <Section
            note={`${bot.name} follows these in every chat. It also keeps them up to date: when you correct it or tell it how you like things done, it saves that here and shows the change in the chat, where you can undo it.`}
          >
            <TextInput
              style={[styles.input, instructionStyles.editor]}
              value={draft}
              onChangeText={(value) => { setDraft(value); setError(""); }}
              placeholder={`What ${bot.name} is for, the tone to use, what it should always or never do.`}
              placeholderTextColor={colors.muted}
              multiline
              textAlignVertical="top"
              editable={!saving}
              accessibilityLabel={`Instructions for ${bot.name}`}
            />
          </Section>
          <InlineError text={error} />
          <Button label="Save" primary loading={saving} disabled={!changed} onPress={() => void save()} />
        </SettingsScroll>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const instructionStyles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { marginTop: 40 },
  editor: { minHeight: 260, paddingTop: 14, lineHeight: 22 },
});
