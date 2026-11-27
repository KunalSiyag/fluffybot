import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError } from "../api";
import {
  cancelProviderSignIn,
  completeProviderSignIn,
  loadProviderInstances,
  loadProviderSignIn,
  startProviderSignIn,
  type SignInProof,
} from "../api-providers";
import { errorText } from "../store";
import { colors, fonts, styles } from "../theme";
import type { AuthFlow, InstanceInfo, Session } from "../types";
import { Button, tap } from "./Buttons";
import { Icon } from "./Icon";
import { engineReady, phoneSignInMethod, safeLink } from "./ProviderStatus";

const POLL_MS = 2_000;
const BROWSER_POLL_MS = 3_000;
const FLOW_GONE = "This sign-in is no longer available. Start again.";

interface DeviceCopy {
  start: string;
  enterCode: string;
  open: string;
  note?: string;
}

function deviceCopy(driverKind: string): DeviceCopy {
  switch (driverKind) {
    case "codex":
      return {
        start: "Connect ChatGPT",
        enterCode: "Enter this one-time code on OpenAI's sign-in page:",
        open: "Open ChatGPT sign-in",
        note: "Device-code login may need enabling in ChatGPT security settings or by your ChatGPT admin.",
      };
    case "grokAgent":
      return { start: "Sign in to Grok", enterCode: "Enter this one-time code on xAI's sign-in page:", open: "Open Grok sign-in" };
    case "kimiAgent":
      return { start: "Sign in to Kimi", enterCode: "Enter this one-time code on Kimi's sign-in page:", open: "Open Kimi sign-in" };
    default:
      return { start: "Sign in", enterCode: "Enter this one-time code on the sign-in page:", open: "Open sign-in page" };
  }
}

export function signInDescription(instance: InstanceInfo): string {
  switch (phoneSignInMethod(instance)) {
    case "device-code":
      return "You get a one-time code here and finish signing in on the provider's page. No password sharing.";
    case "paste-code":
      return "Open Anthropic's sign-in page, sign in with your Claude plan, then paste the code it shows you here.";
    case "browser":
      return "Sign in with your Google account in the browser. This page updates by itself when you are done.";
    default:
      return "";
  }
}

function endedText(flow: AuthFlow): string {
  if (flow.phase === "expired") return "This sign-in expired. Start again.";
  if (flow.phase === "cancelled") return "Sign-in cancelled.";
  return flow.message || "Sign-in could not be completed. Try again.";
}

function flowGone(cause: unknown): boolean {
  return cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status);
}

function expiryTime(expiresAt: string | null): string {
  const at = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  return Number.isFinite(at) ? new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
}

type WaitingFlow = AuthFlow & { flowId: string };

type Stage =
  | { kind: "idle"; message?: string }
  | { kind: "starting" }
  | { kind: "waiting"; flow: WaitingFlow }
  | { kind: "succeeded" };

interface ProviderSignInProps {
  session: Session;
  instance: InstanceInfo;
  onSignedIn: () => void;
}

export function ProviderSignIn({ session, instance, onSignedIn }: ProviderSignInProps) {
  const method = phoneSignInMethod(instance);
  const instanceId = instance.instanceId;
  const copy = deviceCopy(instance.driverKind);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [busy, setBusy] = useState<"complete" | "cancel" | "check" | null>(null);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [callbackUrl, setCallbackUrl] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [copied, setCopied] = useState(false);
  const alive = useRef(true);
  const signedIn = useRef(onSignedIn);

  useEffect(() => {
    signedIn.current = onSignedIn;
  });

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const succeed = useCallback(() => {
    setStage({ kind: "succeeded" });
    setError("");
    setCode("");
    setCallbackUrl("");
    signedIn.current();
  }, []);

  const open = async (url: string | null) => {
    const link = safeLink(url);
    if (!link) {
      setError("The sign-in page address was not valid. Cancel and try again.");
      return;
    }
    await Linking.openURL(link).catch((cause: unknown) => setError(errorText(cause)));
  };

  const start = async () => {
    if (stage.kind === "starting") return;
    setStage({ kind: "starting" });
    setError("");
    setCode("");
    setCallbackUrl("");
    setShowPaste(false);
    try {
      const flow = await startProviderSignIn(session, instanceId);
      if (!alive.current) return;
      if (flow.phase === "succeeded") {
        succeed();
        return;
      }
      if (flow.phase !== "waiting" || !flow.flowId) {
        setStage({ kind: "idle", message: flow.phase === "waiting" ? "The engine did not start a sign-in. Try again." : endedText(flow) });
        return;
      }
      setStage({ kind: "waiting", flow: { ...flow, flowId: flow.flowId } });
      if (method !== "device-code") await open(flow.authorizationUrl);
    } catch (cause) {
      if (!alive.current) return;
      setStage({ kind: "idle" });
      setError(errorText(cause));
    }
  };

  useEffect(() => {
    if (stage.kind !== "waiting") return;
    const at = stage.flow.expiresAt ? Date.parse(stage.flow.expiresAt) : Number.NaN;
    if (!Number.isFinite(at)) return;
    const timer = setTimeout(() => setStage({ kind: "idle", message: "This sign-in expired. Start again." }), Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [stage]);

  useEffect(() => {
    if (stage.kind !== "waiting" || method !== "device-code") return;
    const flowId = stage.flow.flowId;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const next = await loadProviderSignIn(session, instanceId, flowId);
        if (stopped) return;
        setError("");
        if (next.phase === "waiting") timer = setTimeout(() => void tick(), POLL_MS);
        else if (next.phase === "succeeded") succeed();
        else setStage({ kind: "idle", message: endedText(next) });
      } catch (cause) {
        if (stopped) return;
        if (flowGone(cause)) {
          setStage({ kind: "idle", message: FLOW_GONE });
          return;
        }
        setError(errorText(cause));
        timer = setTimeout(() => void tick(), POLL_MS);
      }
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [stage, method, session, instanceId, succeed]);

  useEffect(() => {
    if (stage.kind !== "waiting" || method !== "browser") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const ready = await loadProviderInstances(session)
        .then((list) => list.some((candidate) => candidate.instanceId === instanceId && engineReady(candidate)))
        .catch(() => false);
      if (stopped) return;
      if (ready) succeed();
      else timer = setTimeout(() => void tick(), BROWSER_POLL_MS);
    };
    timer = setTimeout(() => void tick(), BROWSER_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [stage, method, session, instanceId, succeed]);

  if (!method) {
    return <Text style={styles.muted}>Sign in to this engine on the computer running FluffyBot.</Text>;
  }

  const flow = stage.kind === "waiting" ? stage.flow : null;

  const complete = async (proof: SignInProof) => {
    if (!flow) return;
    setBusy("complete");
    setError("");
    try {
      await completeProviderSignIn(session, instanceId, flow.flowId, proof);
      if (alive.current) succeed();
    } catch (cause) {
      if (!alive.current) return;
      if (flowGone(cause)) {
        setStage({ kind: "idle", message: FLOW_GONE });
        return;
      }
      const message = errorText(cause);
      const stillWaiting = method === "browser"
        ? true
        : await loadProviderSignIn(session, instanceId, flow.flowId).then((next) => next.phase === "waiting").catch(() => false);
      if (!alive.current) return;
      if (stillWaiting) setError(message);
      else setStage({ kind: "idle", message });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const cancel = async () => {
    if (!flow) return;
    setBusy("cancel");
    await cancelProviderSignIn(session, instanceId, flow.flowId).catch(() => undefined);
    if (!alive.current) return;
    setBusy(null);
    setError("");
    setStage({ kind: "idle", message: "Sign-in cancelled." });
  };

  const checkNow = async () => {
    setBusy("check");
    setError("");
    const ready = await loadProviderInstances(session, true)
      .then((list) => list.some((candidate) => candidate.instanceId === instanceId && engineReady(candidate)))
      .catch((cause: unknown) => {
        setError(errorText(cause));
        return false;
      });
    if (!alive.current) return;
    setBusy(null);
    if (ready) succeed();
    else setError((current) => current || "Not signed in yet. Finish in the browser, then check again.");
  };

  const copyCode = async () => {
    if (!flow?.userCode) return;
    tap();
    await Clipboard.setStringAsync(flow.userCode);
    setCopied(true);
    setTimeout(() => {
      if (alive.current) setCopied(false);
    }, 2_000);
  };

  if (stage.kind === "succeeded") {
    return (
      <View style={signInStyles.line}>
        <Icon name="checkmark-circle" size={18} color={colors.accent} />
        <Text style={signInStyles.success}>Signed in. Your models are being refreshed.</Text>
      </View>
    );
  }

  const expires = flow ? expiryTime(flow.expiresAt) : "";

  return (
    <View style={signInStyles.wrap}>
      {flow && method === "device-code" && (
        flow.userCode ? (
          <>
            <Text style={styles.muted}>{copy.enterCode}</Text>
            <View style={signInStyles.codeBox}>
              <Text style={signInStyles.code} selectable>{flow.userCode}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Copy sign-in code"
                hitSlop={8}
                onPress={() => void copyCode()}
                style={({ pressed }) => [signInStyles.copy, pressed && { backgroundColor: colors.pressed }]}
              >
                <Icon name={copied ? "checkmark" : "copy-outline"} size={20} color={copied ? colors.accent : colors.secondary} />
              </Pressable>
            </View>
            <Button label={copy.open} primary onPress={() => void open(flow.authorizationUrl)} />
          </>
        ) : (
          <Text style={styles.error}>The engine did not return a sign-in code. Cancel and try again.</Text>
        )
      )}

      {flow && method === "paste-code" && (
        <>
          <Text style={signInStyles.step}>1. Open Anthropic's sign-in page and sign in.</Text>
          <Button label="Open Claude sign-in" onPress={() => void open(flow.authorizationUrl)} />
          <Text style={signInStyles.step}>2. Copy the code it shows and paste it here.</Text>
          <TextInput
            style={styles.input}
            value={code}
            onChangeText={setCode}
            placeholder="Paste the sign-in code"
            placeholderTextColor={colors.faint}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            editable={busy === null}
            returnKeyType="done"
            onSubmitEditing={() => { if (code.trim()) void complete({ code: code.trim() }); }}
          />
          <Button
            label="Finish sign-in"
            primary
            disabled={!code.trim() || busy !== null}
            loading={busy === "complete"}
            onPress={() => void complete({ code: code.trim() })}
          />
        </>
      )}

      {flow && method === "browser" && (
        <>
          <Button label="Open the sign-in page again" onPress={() => void open(flow.authorizationUrl)} />
          <Button label="I finished signing in" disabled={busy !== null} loading={busy === "check"} onPress={() => void checkNow()} />
          <Pressable accessibilityRole="button" onPress={() => setShowPaste((shown) => !shown)}>
            <Text style={signInStyles.link}>The last page did not load?</Text>
          </Pressable>
          {showPaste && (
            <>
              <Text style={styles.muted}>Copy the full address of the page that did not load and paste it here.</Text>
              <TextInput
                style={styles.input}
                value={callbackUrl}
                onChangeText={setCallbackUrl}
                placeholder="http://localhost:…/?code=…"
                placeholderTextColor={colors.faint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                keyboardType="url"
                editable={busy === null}
              />
              <Button
                label="Send address"
                disabled={!callbackUrl.trim() || busy !== null}
                loading={busy === "complete"}
                onPress={() => void complete({ callbackUrl: callbackUrl.trim() })}
              />
            </>
          )}
        </>
      )}

      {flow && (
        <>
          <View style={signInStyles.line}>
            <ActivityIndicator size="small" color={colors.muted} />
            <Text style={styles.muted}>Waiting for you to finish signing in…</Text>
          </View>
          {!!expires && <Text style={signInStyles.faint}>{`${method === "device-code" ? "Code expires" : "Sign-in expires"} at ${expires}`}</Text>}
          <Button label="Cancel sign-in" disabled={busy !== null} loading={busy === "cancel"} onPress={() => void cancel()} />
        </>
      )}

      {!flow && (
        <>
          {stage.kind === "idle" && !!stage.message && <Text style={styles.muted}>{stage.message}</Text>}
          {stage.kind === "starting" && method === "browser" && (
            <Text style={styles.muted}>Starting can take up to 90 seconds. Your browser opens when it is ready.</Text>
          )}
          <Button
            label={stage.kind === "idle" && (stage.message || error) ? "Try again" : method === "device-code" ? copy.start : method === "paste-code" ? "Sign in to Claude" : "Sign in with Google"}
            primary
            loading={stage.kind === "starting"}
            onPress={() => void start()}
          />
        </>
      )}

      {!!error && <Text style={styles.error}>{error}</Text>}
      {method === "device-code" && !!copy.note && <Text style={signInStyles.faint}>{copy.note}</Text>}
    </View>
  );
}

const signInStyles = StyleSheet.create({
  wrap: { gap: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 9 },
  success: { flex: 1, color: colors.text, fontSize: 15, lineHeight: 21 },
  step: { color: colors.text, fontSize: 15, lineHeight: 21 },
  faint: { color: colors.muted, fontSize: 12.5, lineHeight: 17 },
  link: { color: colors.accent, fontSize: 14, lineHeight: 20 },
  codeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.code,
    borderRadius: 14,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 10,
  },
  code: { flex: 1, color: colors.text, fontFamily: fonts.mono, fontSize: 26, fontWeight: "700", letterSpacing: 3 },
  copy: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
});
