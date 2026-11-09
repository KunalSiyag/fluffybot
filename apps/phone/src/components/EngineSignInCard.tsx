import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { completeInstanceAuth, loadInstanceAuthStatus, startInstanceAuth } from "../api";
import { colors, styles } from "../theme";
import type { AuthFlow, Bot, InstanceInfo, Session } from "../types";
import { Button } from "./Buttons";

interface EngineSignInCardProps {
  session: Session;
  bot: Bot;
  instance: InstanceInfo | null;
  onSucceeded: () => void;
}

export function EngineSignInCard({ session, bot, instance, onSucceeded }: EngineSignInCardProps) {
  const [flow, setFlow] = useState<AuthFlow | null>(null);
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const generation = useRef(0);
  const succeeded = useRef(onSucceeded);
  succeeded.current = onSucceeded;

  useEffect(() => {
    generation.current += 1;
    setFlow(null);
    setStarting(false);
    setSubmitting(false);
    setCode("");
    setError("");
    setDismissed(false);
    return () => { generation.current += 1; };
  }, [bot.id, bot.threadId, instance?.instanceId]);

  useEffect(() => {
    if (flow?.phase !== "waiting") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!flow.flowId) {
        setError("The engine did not start a sign-in flow. Try again.");
        setFlow(null);
        return;
      }
      const expiresAt = flow.expiresAt ? Date.parse(flow.expiresAt) : NaN;
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
        setFlow(null);
        setError("This sign-in expired. Try again.");
        return;
      }
      try {
        const next = await loadInstanceAuthStatus(session, instance?.instanceId ?? "", flow.flowId);
        if (cancelled) return;
        if (next.phase === "waiting") {
          timer = setTimeout(() => void poll(), 2500);
        } else if (next.phase === "succeeded") {
          setDismissed(true);
          setFlow(next);
          succeeded.current();
        } else {
          setFlow(next);
          setError("Sign-in failed. Try again.");
        }
      } catch (cause) {
        if (!cancelled) {
          setFlow(null);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    };
    timer = setTimeout(() => void poll(), 2500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [flow, instance?.instanceId, session]);

  if (dismissed) return null;

  const start = async () => {
    if (!instance || starting) return;
    const requestGeneration = generation.current + 1;
    generation.current = requestGeneration;
    setStarting(true);
    setError("");
    setCode("");
    try {
      const next = await startInstanceAuth(session, instance.instanceId);
      if (generation.current !== requestGeneration) return;
      if (next.phase === "succeeded") {
        setDismissed(true);
        succeeded.current();
      } else if (next.phase === "failed") {
        setError("Sign-in failed. Try again.");
      } else {
        setFlow(next);
      }
    } catch (cause) {
      if (generation.current === requestGeneration) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (generation.current === requestGeneration) setStarting(false);
    }
  };

  const complete = async () => {
    if (!instance || !flow?.flowId || !code.trim() || submitting) return;
    const requestGeneration = generation.current;
    setSubmitting(true);
    setError("");
    try {
      await completeInstanceAuth(session, instance.instanceId, flow.flowId, code.trim());
      if (generation.current === requestGeneration) setCode("");
    } catch (cause) {
      if (generation.current === requestGeneration) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (generation.current === requestGeneration) setSubmitting(false);
    }
  };

  const openAuthorizationUrl = async () => {
    if (!flow?.authorizationUrl) return;
    try {
      await Linking.openURL(flow.authorizationUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <View style={signInStyles.card}>
      <Text style={signInStyles.title}>{bot.name} needs a sign-in</Text>
      {instance ? <Text style={styles.subtitle}>{instance.displayName}</Text> : null}
      {!instance ? (
        <Text style={[styles.muted, signInStyles.message]}>Sign in from a computer's Dotbox app for this engine.</Text>
      ) : instance.access === "api" ? (
        <Text style={[styles.muted, signInStyles.message]}>Add its API key in Dotbox Settings on a computer.</Text>
      ) : (
        <>
          {flow?.phase === "waiting" && (
            <View style={signInStyles.waiting}>
              {flow.authorizationUrl ? (
                <Pressable accessibilityRole="link" onPress={() => void openAuthorizationUrl()}>
                  <Text style={signInStyles.link}>{flow.authorizationUrl}</Text>
                </Pressable>
              ) : null}
              {flow.userCode ? <Text style={signInStyles.userCode}>{flow.userCode}</Text> : null}
              {instance.authentication?.method === "paste-code" && (
                <View style={signInStyles.codeRow}>
                  <TextInput
                    style={[styles.input, signInStyles.codeInput]}
                    value={code}
                    onChangeText={setCode}
                    placeholder="Paste the sign-in code"
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!submitting}
                  />
                  <Button
                    label="Submit"
                    primary
                    onPress={() => void complete()}
                    disabled={!code.trim()}
                    loading={submitting}
                    style={signInStyles.submit}
                  />
                </View>
              )}
              <View style={signInStyles.pollStatus}>
                <ActivityIndicator color={colors.accent} size="small" />
                <Text style={styles.muted}>Waiting for sign-in…</Text>
              </View>
            </View>
          )}
          {!!error && <Text style={[styles.error, signInStyles.message]}>{error}</Text>}
          {flow?.phase !== "waiting" && (
            <Button
              label={error ? "Retry" : "Sign in"}
              primary
              onPress={() => void start()}
              loading={starting}
              style={signInStyles.button}
            />
          )}
        </>
      )}
    </View>
  );
}

const signInStyles = StyleSheet.create({
  card: {
    marginHorizontal: 12,
    marginTop: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  title: { color: colors.text, fontSize: 16, fontWeight: "700" },
  message: { marginTop: 10 },
  waiting: { marginTop: 12, gap: 12 },
  link: { color: colors.accent, fontSize: 14, lineHeight: 20, textDecorationLine: "underline" },
  userCode: {
    color: colors.text,
    fontFamily: "monospace",
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: 3,
    textAlign: "center",
  },
  codeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  codeInput: { flex: 1 },
  submit: { paddingHorizontal: 12 },
  pollStatus: { flexDirection: "row", alignItems: "center", gap: 9 },
  button: { marginTop: 12, alignSelf: "flex-start" },
});
