import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Linking, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { giveBotEmail, loadBotEmail, removeBotEmail, saveAgentMailKey, type BotEmailState } from "../../api-email";
import { Button, tap } from "../../components/Buttons";
import { Group, Note, Row, SectionLabel } from "../../components/List";
import { errorText } from "../../store";
import { colors, styles } from "../../theme";
import type { Session } from "../../types";
import { confirm } from "../account/parts";

const AGENTMAIL_SIGN_UP = "https://agentmail.to";

export function BotEmail({ session, botId, botName }: { session: Session; botId: string; botName: string }) {
  const [state, setState] = useState<BotEmailState | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"key" | "give" | "remove" | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(() => {
    loadBotEmail(session, botId).then(setState, (cause: unknown) => setError(errorText(cause)));
  }, [session, botId]);
  useEffect(refresh, [refresh]);

  const run = async (name: "key" | "give" | "remove", work: () => Promise<unknown>) => {
    if (busy) return;
    tap();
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

  const saveKey = () => run("key", async () => {
    await saveAgentMailKey(session, key.trim());
    setKey("");
    setState(await loadBotEmail(session, botId));
  });
  const give = () => run("give", async () => setState(await giveBotEmail(session, botId)));
  const remove = async () => {
    if (!state?.address) return;
    const sure = await confirm(`Remove ${state.address}?`, `Mail to this address stops reaching ${botName}, and the inbox is deleted from your AgentMail account. You can make a new address later.`, "Remove");
    if (sure) await run("remove", async () => setState(await removeBotEmail(session, botId)));
  };
  const copy = async () => {
    if (!state?.address) return;
    await Clipboard.setStringAsync(state.address);
    tap();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <View>
      <SectionLabel>Email</SectionLabel>
      {state === null ? (
        <Group><View style={emailStyles.loading}>{error ? <Text style={styles.error}>{error}</Text> : <ActivityIndicator color={colors.muted} />}</View></Group>
      ) : state.address ? (
        <Group>
          <Row icon="mail-outline" title={state.address} subtitle={copied ? "Copied" : "Tap to copy"} chevron={false} onPress={() => void copy()} />
          <Row icon="share-outline" title="Share address" onPress={() => void Share.share({ message: `Email ${botName}: ${state.address}` })} />
          <Row title="Remove address" destructive chevron={false} loading={busy === "remove"} disabled={busy !== null} onPress={() => void remove()} />
        </Group>
      ) : state.keySet ? (
        <Group>
          <Row icon="mail-outline" title={`Give ${botName} an email address`} subtitle="People can email it, and it answers by email." loading={busy === "give"} disabled={busy !== null} onPress={() => void give()} />
        </Group>
      ) : (
        <View style={emailStyles.keyCard}>
          <Text style={emailStyles.keyTitle}>{`Let people email ${botName}`}</Text>
          <Text style={styles.muted}>Addresses come from AgentMail. Its free plan has 3 inboxes and 100 emails a day. Make a free account, create an API key and paste it here.</Text>
          <TextInput
            style={styles.input}
            value={key}
            onChangeText={setKey}
            placeholder="AgentMail API key"
            placeholderTextColor={colors.muted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            editable={busy === null}
          />
          <View style={emailStyles.actions}>
            <Button label="Get a free key" onPress={() => void Linking.openURL(AGENTMAIL_SIGN_UP)} style={{ flex: 1 }} />
            <Button label="Save key" primary loading={busy === "key"} disabled={!key.trim()} onPress={() => void saveKey()} style={{ flex: 1 }} />
          </View>
        </View>
      )}
      {!!error && state !== null && <Text style={[styles.error, emailStyles.error]}>{error}</Text>}
      <Note>{`Anyone can email this address. ${botName} reads each email as a stranger's message and replies only to the sender. Saved logins and secrets stay locked while it handles mail; it tells you here when something needs you.`}</Note>
    </View>
  );
}

const emailStyles = StyleSheet.create({
  loading: { padding: 18, alignItems: "center" },
  keyCard: { gap: 12, padding: 16, backgroundColor: colors.surface, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  keyTitle: { color: colors.text, fontSize: 16.5, fontWeight: "600" },
  actions: { flexDirection: "row", gap: 10 },
  error: { marginTop: 8, marginHorizontal: 18 },
});
