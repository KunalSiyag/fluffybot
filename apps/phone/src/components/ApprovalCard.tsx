import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from "react-native";
import { respondToCard } from "../api";
import type { Message, OptionCard, Session } from "../types";
import { colors, styles } from "../theme";
import { Button } from "./Buttons";

interface ApprovalCardProps {
  session: Session;
  threadId: string;
  message: Message;
  onAnswered: (message: Message) => void;
}

function cardResponse(card: OptionCard, answer: string) {
  if (!card.tool) return { behavior: "answer" as const, message: answer };
  return { behavior: answer === "Deny" ? "deny" as const : "allow" as const };
}

function answeredText(answered: OptionCard["answered"]): string {
  if (typeof answered === "string") return answered;
  if (answered && typeof answered === "object") return answered.answer ?? "Answered";
  return "Answered";
}

export function ApprovalCard({ session, threadId, message, onAnswered }: ApprovalCardProps) {
  const card = message.card;
  const [freeText, setFreeText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (!card) return null;
  const finished = Boolean(card.answered) || Boolean(card.dismissed) || Boolean(card.expired);

  const answer = async (value: string) => {
    if (!value.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      await respondToCard(session, threadId, card.requestId, cardResponse(card, value));
      onAnswered({ ...message, card: { ...card, answered: value } });
      setFreeText("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={cardStyles.card}>
      <Text style={cardStyles.title}>{card.title || (card.requestType === "question" ? "Question" : "Approval needed")}</Text>
      {!!card.subtitle && <Text style={styles.muted}>{card.subtitle}</Text>}
      {card.expired ? (
        <Text style={styles.muted}>This request expired.</Text>
      ) : card.dismissed ? (
        <Text style={styles.muted}>This request was dismissed.</Text>
      ) : card.answered ? (
        <Text style={cardStyles.answered}>Answered: {answeredText(card.answered)}</Text>
      ) : (
        <View style={cardStyles.actions}>
          {(card.options ?? []).map((option) => (
            <Button key={option} label={option} onPress={() => void answer(option)} disabled={sending} />
          ))}
          {(card.allowKey || card.requestType === "question") && (
            <View style={cardStyles.freeText}>
              <TextInput
                style={styles.input}
                value={freeText}
                onChangeText={setFreeText}
                placeholder="Write an answer…"
                placeholderTextColor={colors.muted}
                multiline
                editable={!sending}
              />
              <Button label="Send answer" primary onPress={() => void answer(freeText)} disabled={!freeText.trim() || sending} />
            </View>
          )}
        </View>
      )}
      {!finished && sending && <ActivityIndicator color={colors.accent} />}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

const cardStyles = StyleSheet.create({
  card: {
    gap: 10,
    padding: 15,
    backgroundColor: colors.raised,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: colors.border,
  },
  title: { color: colors.text, fontSize: 16, fontWeight: "700" },
  actions: { gap: 9, marginTop: 2 },
  freeText: { gap: 9, marginTop: 3 },
  answered: { color: colors.accent, fontSize: 14, lineHeight: 20 },
});
