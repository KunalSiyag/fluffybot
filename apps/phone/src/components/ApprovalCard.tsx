import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { respondToCard, undoCard } from "../api";
import { addMessage, errorText } from "../store";
import { colors, styles } from "../theme";
import type { Message, OptionCard, Session } from "../types";
import { tap } from "./Buttons";
import { Icon } from "./Icon";

function cardResponse(card: OptionCard, answer: string) {
  if (card.requestType === "question" || !card.tool) return { behavior: "answer" as const, message: answer };
  return { behavior: /^(deny|no|reject|decline|don't allow)/i.test(answer) ? "deny" as const : "allow" as const };
}

function answeredText(card: OptionCard): string {
  if (card.answeredText) return card.answeredText;
  if (typeof card.answered === "string") return card.answered;
  if (card.answered && typeof card.answered === "object") return card.answered.answer ?? "Answered";
  return "Answered";
}

export function ApprovalCard({ session, threadId, message }: { session: Session; threadId: string; message: Message }) {
  const card = message.card;
  const [freeText, setFreeText] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [undoing, setUndoing] = useState(false);
  if (!card) return null;
  if (card.autoApplied) {
    const requestId = card.requestId;
    const canUndo = Boolean(card.profileRequest?.undo && requestId && !card.undone);
    const undo = async () => {
      if (!requestId || undoing) return;
      tap();
      setUndoing(true);
      setError("");
      try {
        await undoCard(session, threadId, requestId);
        addMessage(threadId, { ...message, card: { ...card, undone: true } }, false);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setUndoing(false);
      }
    };
    const profile = card.profileRequest;
    const instructions = profile?.changes?.soul;
    const heading = profile
      ? `${profile.targetName ?? "This bot"} updated its ${instructions === undefined ? "profile" : "instructions"}`
      : card.title || "Change applied";
    return (
      <View style={cardStyles.card}>
        <View style={cardStyles.head}>
          <Icon name={card.undone ? "arrow-undo-outline" : "checkmark-circle-outline"} size={20} color={colors.muted} />
          <Text style={cardStyles.title}>{heading}</Text>
        </View>
        {profile ? (
          <>
            {!!profile.reason && <Text style={cardStyles.subtitle}>{profile.reason}</Text>}
            {!!instructions && <Text style={cardStyles.instructions} numberOfLines={10}>{instructions}</Text>}
          </>
        ) : (
          !!card.subtitle && <Text style={cardStyles.subtitle}>{card.subtitle}</Text>
        )}
        <View style={cardStyles.applied}>
          <Text style={cardStyles.answeredText}>{card.undone ? "Undone" : "Applied"}</Text>
          {canUndo && (
            <Pressable accessibilityRole="button" disabled={undoing} onPress={() => void undo()} style={({ pressed }) => [cardStyles.option, pressed && { backgroundColor: colors.pressed }]}>
              {undoing ? <ActivityIndicator size="small" color={colors.text} /> : <Text style={cardStyles.optionText}>Undo</Text>}
            </Pressable>
          )}
        </View>
        {!!error && <Text style={styles.error}>{error}</Text>}
      </View>
    );
  }
  const closed = card.expired || card.dismissed || card.stopped;
  const answered = Boolean(card.answered) && !closed;
  const open = !closed && !answered && Boolean(card.requestId);
  const question = card.requestType === "question";

  const answer = async (value: string) => {
    const requestId = card.requestId;
    if (!value.trim() || sending || !requestId) return;
    tap();
    setSending(value);
    setError("");
    try {
      await respondToCard(session, threadId, requestId, cardResponse(card, value));
      addMessage(threadId, { ...message, card: { ...card, answered: value } }, false);
      setFreeText("");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <View style={cardStyles.card}>
      <View style={cardStyles.head}>
        <Icon name={question ? "help-circle-outline" : "shield-checkmark-outline"} size={20} color={open ? colors.warning : colors.muted} />
        <Text style={cardStyles.title}>{card.title || (question ? "Question" : "Approval needed")}</Text>
      </View>
      {!!card.subtitle && <Text style={cardStyles.subtitle}>{card.subtitle}</Text>}
      {closed ? (
        <Text style={styles.muted}>{card.expired ? "This request expired." : card.stopped ? "Stopped." : "Dismissed."}</Text>
      ) : answered ? (
        <View style={cardStyles.answered}>
          <Icon name="checkmark-circle" size={16} color={colors.accent} />
          <Text style={cardStyles.answeredText}>{answeredText(card)}</Text>
        </View>
      ) : open ? (
        <>
          <View style={cardStyles.options}>
            {(card.options ?? []).map((option) => (
              <Pressable
                key={option}
                accessibilityRole="button"
                disabled={sending !== null}
                onPress={() => void answer(option)}
                style={({ pressed }) => [cardStyles.option, pressed && { backgroundColor: colors.pressed }]}
              >
                {sending === option ? <ActivityIndicator size="small" color={colors.text} /> : <Text style={cardStyles.optionText}>{option}</Text>}
              </Pressable>
            ))}
          </View>
          {question && !card.fixedOptions && (
            <View style={cardStyles.freeText}>
              <TextInput
                style={[styles.input, cardStyles.input]}
                value={freeText}
                onChangeText={setFreeText}
                placeholder="Write an answer…"
                placeholderTextColor={colors.muted}
                multiline
                editable={sending === null}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send answer"
                disabled={!freeText.trim() || sending !== null}
                onPress={() => void answer(freeText)}
                style={[cardStyles.send, (!freeText.trim() || sending !== null) && styles.disabled]}
              >
                <Icon name="arrow-up" size={20} color={colors.background} />
              </Pressable>
            </View>
          )}
        </>
      ) : null}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

const cardStyles = StyleSheet.create({
  card: { gap: 10, padding: 16, backgroundColor: colors.surface, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge, marginRight: 18 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, color: colors.text, fontSize: 16.5, fontWeight: "600" },
  subtitle: { color: colors.secondary, fontSize: 15, lineHeight: 21 },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
  option: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 20, backgroundColor: colors.raised, minWidth: 64, alignItems: "center" },
  optionText: { color: colors.text, fontSize: 15, fontWeight: "600" },
  freeText: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, maxHeight: 120, backgroundColor: colors.raised },
  send: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.text, alignItems: "center", justifyContent: "center" },
  answered: { flexDirection: "row", alignItems: "center", gap: 6 },
  applied: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  instructions: { color: colors.text, fontSize: 15, lineHeight: 21, padding: 12, borderRadius: 14, backgroundColor: colors.raised, overflow: "hidden" },
  answeredText: { color: colors.secondary, fontSize: 15 },
});
