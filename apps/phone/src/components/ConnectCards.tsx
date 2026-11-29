import { useNavigation } from "@react-navigation/native";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, AppState, Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError } from "../api";
import { answerSignIn, authorizeConnector, connectorAction, connectorConnected, saveCustomSecret, secretAction } from "../api-cards";
import { errorText } from "../store";
import { colors, styles } from "../theme";
import type { Message, Session } from "../types";
import { tap } from "./Buttons";
import { Icon, type IconName } from "./Icon";

const STATUS_CHECK_MS = 4_000;
const STATUS_WATCH_MS = 12 * 60_000;

interface CardProps {
  session: Session;
  botId: string;
  threadId: string;
  message: Message;
}

function Card({ icon, title, tint = colors.warning, children }: { icon: IconName; title: string; tint?: string; children: ReactNode }) {
  return (
    <View style={cardStyles.card}>
      <View style={cardStyles.head}>
        <Icon name={icon} size={20} color={tint} />
        <Text style={cardStyles.title}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function Settled({ icon, text, tint = colors.muted, action }: { icon: IconName; text: string; tint?: string; action?: ReactNode }) {
  return (
    <View style={cardStyles.settled}>
      <Icon name={icon} size={16} color={tint} />
      <Text style={cardStyles.settledText} numberOfLines={2}>{text}</Text>
      {action}
    </View>
  );
}

function Action({ label, onPress, primary, busy, disabled }: { label: string; onPress: () => void; primary?: boolean; busy?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={busy || disabled}
      onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [cardStyles.action, primary && cardStyles.primary, (disabled && !busy) && styles.disabled, pressed && { opacity: 0.8 }]}
    >
      {busy
        ? <ActivityIndicator size="small" color={primary ? colors.background : colors.text} />
        : <Text style={[cardStyles.actionText, primary && cardStyles.primaryText]}>{label}</Text>}
    </Pressable>
  );
}

function useBusy() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const run = async (name: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(name);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, run };
}

export function ConnectorRequestCard({ session, botId, threadId, message }: CardProps) {
  const navigation = useNavigation();
  const connector = message.connector!;
  const { busy, error, setError, run } = useBusy();
  const [refusal, setRefusal] = useState("");
  const isMcp = connector.source === "mcp";
  const authorizing = connector.status === "authorizing";
  const gone = connector.dismissed || connector.superseded;

  useEffect(() => {
    if (!authorizing || gone) return;
    const startedAt = Date.now();
    const check = () => void connectorConnected(session, botId, message.id, threadId).catch(() => undefined);
    const timer = setInterval(() => {
      if (Date.now() - startedAt >= STATUS_WATCH_MS) clearInterval(timer);
      else check();
    }, STATUS_CHECK_MS);
    const back = AppState.addEventListener("change", (state) => { if (state === "active") check(); });
    return () => { clearInterval(timer); back.remove(); };
  }, [authorizing, gone, session, botId, message.id, threadId]);

  if (gone) return null;
  if (connector.status === "connected") {
    const canContinue = !connector.resumed && !connector.stopped;
    return (
      <View style={{ gap: 6 }}>
        <Settled
          icon="checkmark-circle"
          tint={colors.accent}
          text={`${connector.label} connected${connector.resumed ? " · continuing" : connector.stopped ? " · stopped" : ""}`}
          action={canContinue
            ? <Action label="Continue" busy={busy === "resume"} onPress={() => void run("resume", () => connectorAction(session, botId, message.id, threadId, "resume"))} />
            : undefined}
        />
        {!!error && <Text style={styles.error}>{error}</Text>}
      </View>
    );
  }
  if (connector.stopped) return <Settled icon="close-circle-outline" text={`${connector.label} · stopped`} />;

  const connect = () => void run("connect", async () => {
    setRefusal("");
    try {
      const result = await authorizeConnector(session, botId, message.id, threadId);
      if (typeof result.url !== "string" || !/^https?:\/\//i.test(result.url)) throw new Error("FluffyBot did not return a sign-in page.");
      await Linking.openURL(result.url);
    } catch (cause) {
      if (isMcp && cause instanceof ApiError && cause.status === 409) {
        setRefusal(cause.message);
        return;
      }
      throw cause;
    }
  });
  const shownError = error || connector.error || "";

  return (
    <Card icon="extension-puzzle-outline" title={isMcp ? `Sign in to ${connector.label}` : `Connect ${connector.label}`}>
      {!!connector.description && <Text style={cardStyles.body}>{connector.description}</Text>}
      {authorizing && (
        <View style={cardStyles.waiting}>
          <ActivityIndicator size="small" color={colors.muted} />
          <Text style={styles.muted}>Waiting for you to finish signing in…</Text>
        </View>
      )}
      {!!refusal && (
        <>
          <Text style={cardStyles.body}>{refusal}</Text>
          <Action label="Open Apps" primary onPress={() => navigation.navigate("Apps")} />
        </>
      )}
      {!!shownError && <Text style={styles.error}>{shownError}</Text>}
      {!refusal && (
        <View style={cardStyles.actions}>
          <Action
            label={authorizing ? "Open again" : connector.status === "failed" ? "Try again" : isMcp ? "Sign in" : "Connect"}
            primary
            busy={busy === "connect"}
            onPress={connect}
          />
          <Action label="Not now" onPress={() => { setError(""); void connectorAction(session, botId, message.id, threadId, "dismiss").catch(() => undefined); }} />
        </View>
      )}
    </Card>
  );
}

export function SecretRequestCard({ session, botId, threadId, message }: CardProps) {
  const navigation = useNavigation();
  const secret = message.secret!;
  const { busy, error, setError, run } = useBusy();
  const [value, setValue] = useState("");
  const custom = secret.target === "customSecret";

  if (secret.superseded) return null;
  if (secret.provided) {
    return <Settled icon="lock-closed" tint={colors.accent} text={`${secret.label} saved securely${secret.resumed ? " · continuing" : ""}`} />;
  }
  if (secret.dismissed) return <Settled icon="close-circle-outline" text={`${secret.label} · not provided`} />;
  if (secret.stopped) return <Settled icon="close-circle-outline" text={`${secret.label} · stopped`} />;

  const save = () => void run("save", async () => {
    await saveCustomSecret(session, botId, message.id, threadId, value.trim());
    setValue("");
  });
  const shownError = error || secret.error || "";

  return (
    <Card icon="key-outline" title={secret.label}>
      <Text style={cardStyles.body}>{custom && secret.reason ? secret.reason : secret.description}</Text>
      {custom ? (
        <View style={cardStyles.field}>
          <TextInput
            style={[styles.input, cardStyles.input]}
            value={value}
            onChangeText={setValue}
            placeholder={secret.placeholder || "Paste it here"}
            placeholderTextColor={colors.muted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            editable={busy === null}
          />
          <Action label="Save" primary busy={busy === "save"} disabled={!value.trim()} onPress={save} />
        </View>
      ) : (
        <Text style={styles.muted}>Add it in Account on this phone, then tap I've added it. The key goes to FluffyBot's settings, never into the chat.</Text>
      )}
      {!!shownError && <Text style={styles.error}>{shownError}</Text>}
      <View style={cardStyles.actions}>
        {!custom && <Action label="Open Account" onPress={() => navigation.navigate("Account")} />}
        {!custom && <Action label="I've added it" primary busy={busy === "provided"} onPress={() => void run("provided", () => secretAction(session, botId, message.id, threadId, "provided"))} />}
        {!!secret.helpUrl && <Action label="Get a key" onPress={() => void Linking.openURL(secret.helpUrl).catch(() => undefined)} />}
        <Action label="Not now" onPress={() => { setError(""); void secretAction(session, botId, message.id, threadId, "dismiss").catch(() => undefined); }} />
      </View>
    </Card>
  );
}

export function SignInRequestCard({ session, botId, threadId, message }: CardProps) {
  const navigation = useNavigation();
  const card = message.signIn!;
  const { busy, error, run } = useBusy();

  if (card.superseded) return null;
  if (card.answeredInChat) return <Settled icon="chatbubble-outline" text={`${card.site} · answered in chat`} />;
  if (card.done) return <Settled icon="checkmark-circle" tint={colors.accent} text={`Signed in to ${card.site}${card.resumed ? " · continuing" : ""}`} />;
  if (card.cancelled) return <Settled icon="close-circle-outline" text={`${card.site} · not signed in`} />;
  if (card.stopped) return <Settled icon="close-circle-outline" text={`${card.site} · stopped`} />;

  const onComputer = card.place === "cloud";
  const inBrowser = card.place === "browser";
  const answer = (choice: "done" | "cancel") => void run(choice, () => answerSignIn(session, botId, message.id, threadId, choice));
  const shownError = error || card.error || "";

  return (
    <Card icon="log-in-outline" title={`Sign in to ${card.site}`}>
      {!!card.reason && <Text style={cardStyles.body}>{card.reason}</Text>}
      <Text style={styles.muted}>
        {onComputer
          ? "The page is open on the bot's computer. Take control there, sign in, give control back, then tap Done."
          : inBrowser
            ? "The page is open in the bot's browser. Open it, take control, sign in, hand it back, then tap Done."
            : "Sign in where the bot is working, then tap Done."}
      </Text>
      {!!shownError && <Text style={styles.error}>{shownError}</Text>}
      <View style={cardStyles.actions}>
        {onComputer && <Action label="Open computer" primary onPress={() => navigation.navigate("Computer", { botId })} />}
        {inBrowser && <Action label="Open browser" primary onPress={() => navigation.navigate("Browser", { botId, threadId })} />}
        <Action label="Done" primary={!onComputer && !inBrowser} busy={busy === "done"} onPress={() => answer("done")} />
        <Action label="Cancel" busy={busy === "cancel"} onPress={() => answer("cancel")} />
      </View>
    </Card>
  );
}

const cardStyles = StyleSheet.create({
  card: { gap: 10, padding: 16, backgroundColor: colors.surface, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge, marginRight: 18 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, color: colors.text, fontSize: 16.5, fontWeight: "600" },
  body: { color: colors.secondary, fontSize: 15, lineHeight: 21 },
  waiting: { flexDirection: "row", alignItems: "center", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
  action: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 20, backgroundColor: colors.raised, minWidth: 64, alignItems: "center" },
  actionText: { color: colors.text, fontSize: 15, fontWeight: "600" },
  primary: { backgroundColor: colors.text },
  primaryText: { color: colors.background },
  field: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: { flex: 1, backgroundColor: colors.raised },
  settled: { flexDirection: "row", alignItems: "center", gap: 8, marginRight: 18 },
  settledText: { flex: 1, color: colors.secondary, fontSize: 14.5 },
});
