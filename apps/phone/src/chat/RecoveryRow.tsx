import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { setThreadModel } from "../api-providers";
import { tap } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { errorText, mergeBot, useBot } from "../store";
import { colors } from "../theme";
import type { Session, TurnRecovery } from "../types";

const TITLES: Record<TurnRecovery["kind"], string> = {
  model: "Switched model for this turn",
  "safe-request": "Sent a simpler request",
  tools: "Left out tools the AI refused",
  context: "Shortened the conversation",
  restart: "Restarted the AI",
};

export function RecoveryRow({ session, threadId, botId, text, recovery }: {
  session: Session; threadId: string; botId: string | undefined; text: string; recovery: TurnRecovery;
}) {
  const bot = useBot(botId);
  const [state, setState] = useState<"idle" | "saving" | "kept" | { error: string }>("idle");
  const keep = recovery.keep;
  const alreadyKept = keep && bot?.modelSelection?.instanceId === keep.instanceId && bot.modelSelection.model === keep.model;

  const keepModel = async () => {
    if (!keep || !botId || state === "saving") return;
    tap();
    setState("saving");
    try {
      mergeBot(await setThreadModel(session, botId, threadId, { modelSelection: { instanceId: keep.instanceId, model: keep.model }, updateBotDefault: true }));
      setState("kept");
    } catch (cause) {
      setState({ error: errorText(cause) });
    }
  };

  return (
    <View style={styles.card} accessibilityRole="summary">
      <View style={styles.head}>
        <Icon name="refresh" size={16} color={colors.accent} />
        <Text style={styles.title}>{TITLES[recovery.kind]}</Text>
      </View>
      <Text style={styles.text}>{text}</Text>
      {keep && botId && (
        state === "kept" || alreadyKept ? (
          <View style={styles.kept}>
            <Icon name="checkmark" size={15} color={colors.muted} />
            <Text style={styles.keptText}>{`Using ${keep.model} from now on`}</Text>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Keep ${keep.model}`}
            disabled={state === "saving"}
            onPress={() => void keepModel()}
            style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.pressed }]}
          >
            {state === "saving" ? <ActivityIndicator size="small" color={colors.text} /> : <Text style={styles.buttonText}>{`Keep ${keep.model}`}</Text>}
          </Pressable>
        )
      )}
      {typeof state === "object" && <Text style={styles.error}>{state.error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 6, padding: 12, borderRadius: 14, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: colors.text, fontSize: 14.5, fontWeight: "600" },
  text: { color: colors.secondary, fontSize: 14.5, lineHeight: 20 },
  button: { alignSelf: "flex-start", marginTop: 4, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.hairline },
  buttonText: { color: colors.text, fontSize: 14, fontWeight: "600" },
  kept: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  keptText: { color: colors.muted, fontSize: 13.5 },
  error: { color: colors.danger, fontSize: 13.5 },
});
