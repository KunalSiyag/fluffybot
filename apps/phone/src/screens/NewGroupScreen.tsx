import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { createGroup } from "../api";
import { BotAvatar } from "../components/Avatar";
import { Button, tap } from "../components/Buttons";
import { GroupAvatar } from "../components/GroupAvatar";
import { Icon } from "../components/Icon";
import { Group as Card, Row, ScreenHeader, SectionLabel } from "../components/List";
import { Screen } from "../components/Screen";
import type { ScreenProps } from "../navigation";
import { errorText, mergeGroup, useApp, useSession } from "../store";
import { colors, styles } from "../theme";
import type { Responder } from "../types";
import { RESPONDERS } from "./GroupScreen";

export function NewGroupScreen({ navigation }: ScreenProps<"NewGroup">) {
  const session = useSession();
  const bots = useApp((state) => state.bots.filter((bot) => !bot.hidden));
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [responder, setResponder] = useState<Responder["kind"]>("everyone");
  const [lead, setLead] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!session) return null;

  const toggle = (botId: string) => {
    tap();
    setPicked((current) => (current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId]));
  };

  const create = async () => {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    setError("");
    try {
      const defaultResponder: Responder = responder === "member"
        ? { kind: "member", botId: lead && picked.includes(lead) ? lead : picked[0]! }
        : { kind: responder } as Responder;
      const group = await createGroup(session, {
        ...(name.trim() ? { name: name.trim() } : {}),
        memberIds: picked,
        setup: { bulletin: "", defaultResponder },
      });
      mergeGroup(group);
      navigation.goBack();
      navigation.navigate("GroupChat", { groupId: group.id });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen edges={["top", "left", "right", "bottom"]}>
      <ScreenHeader title="New group chat" backIcon="close" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={newGroupStyles.content} keyboardShouldPersistTaps="handled">
          <View style={newGroupStyles.preview}>
            <GroupAvatar group={{ memberIds: picked }} bots={bots} session={session} size={92} />
            {picked.length === 0 && <Text style={styles.muted}>Pick the bots that should talk together</Text>}
          </View>
          <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Name (for example, Website launch)" placeholderTextColor={colors.muted} maxLength={100} />

          <View>
            <SectionLabel>Bots</SectionLabel>
            <Card>
              {bots.map((bot) => (
                <Row
                  key={bot.id}
                  title={bot.name}
                  subtitle={bot.title || undefined}
                  leading={<BotAvatar bot={bot} session={session} size={34} />}
                  onPress={() => toggle(bot.id)}
                  chevron={false}
                  value={picked.includes(bot.id) ? "✓" : undefined}
                />
              ))}
            </Card>
          </View>

          <View>
            <SectionLabel>Who answers</SectionLabel>
            <Card>
              {RESPONDERS.map((option) => (
                <Row
                  key={option.kind}
                  title={option.title}
                  subtitle={option.subtitle}
                  leading={<Icon name={responder === option.kind ? "radio-button-on" : "radio-button-off"} size={20} color={responder === option.kind ? colors.accent : colors.muted} />}
                  onPress={() => { tap(); setResponder(option.kind); }}
                  chevron={false}
                />
              ))}
            </Card>
          </View>

          {responder === "member" && picked.length > 0 && (
            <View>
              <SectionLabel>Lead bot</SectionLabel>
              <Card>
                {picked.map((botId) => {
                  const bot = bots.find((candidate) => candidate.id === botId);
                  if (!bot) return null;
                  const chosen = (lead ?? picked[0]) === botId;
                  return (
                    <Row key={botId} title={bot.name} leading={<BotAvatar bot={bot} session={session} size={30} />} onPress={() => { tap(); setLead(botId); }} chevron={false} value={chosen ? "✓" : undefined} />
                  );
                })}
              </Card>
            </View>
          )}

          {!!error && <Text style={styles.error}>{error}</Text>}
          <Button
            label={picked.length ? `Create group chat · ${picked.length} ${picked.length === 1 ? "bot" : "bots"}` : "Pick at least one bot"}
            primary
            loading={busy}
            disabled={picked.length === 0}
            onPress={() => void create()}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const newGroupStyles = StyleSheet.create({
  content: { padding: 20, gap: 18, paddingBottom: 40 },
  preview: { alignItems: "center", gap: 10, minHeight: 100, justifyContent: "center" },
});
