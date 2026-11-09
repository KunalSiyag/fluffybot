import { useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { deleteGroup, holdGroupMember, patchGroup } from "../api";
import { BotAvatar } from "../components/Avatar";
import { Button, CircleButton, tap } from "../components/Buttons";
import { GroupAvatar } from "../components/GroupAvatar";
import { Icon } from "../components/Icon";
import { EmptyState, Group as Card, Note, Row, SectionLabel } from "../components/List";
import { Screen } from "../components/Screen";
import type { ScreenProps } from "../navigation";
import { errorText, isAdmin, mergeGroup, removeGroup, useApp, useGroup, useSession } from "../store";
import { colors, styles } from "../theme";
import type { Bot, Responder } from "../types";
import { responderHint } from "./GroupChatScreen";

export const RESPONDERS: Array<{ kind: Responder["kind"]; title: string; subtitle: string }> = [
  { kind: "everyone", title: "Everyone", subtitle: "Every bot answers, one after another, each seeing the others' replies." },
  { kind: "mentions", title: "Only when mentioned", subtitle: "Bots answer when you @mention them, and can @mention each other." },
  { kind: "auto", title: "Dotbox picks", subtitle: "Dotbox chooses the best bot (or everyone) for each message." },
  { kind: "member", title: "A lead bot", subtitle: "One bot answers and brings the others in when it needs them." },
];

export function GroupScreen({ navigation, route }: ScreenProps<"Group">) {
  const { groupId } = route.params;
  const session = useSession();
  const group = useGroup(groupId);
  const bots = useApp((state) => state.bots);
  const admin = useApp(isAdmin);
  const [editing, setEditing] = useState<"name" | "bulletin" | "members" | "responder" | null>(null);
  const [name, setName] = useState("");
  const [bulletin, setBulletin] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (!session || !group) {
    return (
      <Screen>
        <View style={detailStyles.topBar}>
          <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
        </View>
        <EmptyState title="This group chat is gone" icon="chatbubbles-outline" />
      </Screen>
    );
  }

  const members = group.memberIds.map((id) => bots.find((bot) => bot.id === id)).filter((bot): bot is Bot => Boolean(bot));
  const candidates = bots.filter((bot) => !bot.hidden);

  const save = async (patch: Record<string, unknown>) => {
    setSaving(true);
    setError("");
    try {
      mergeGroup(await patchGroup(session, group.id, patch));
      setEditing(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  const setResponder = (kind: Responder["kind"], botId?: string) => {
    tap();
    const responder: Responder = kind === "member" ? { kind, botId: botId ?? members[0]?.id ?? "" } : { kind } as Responder;
    void save({ defaultResponder: responder });
  };

  const toggleHold = async (bot: Bot) => {
    const held = Boolean(group.holds?.[bot.id]);
    try {
      mergeGroup(await holdGroupMember(session, group.id, bot.id, !held));
    } catch (cause) {
      Alert.alert("Couldn't change that", errorText(cause));
    }
  };

  const remove = () => {
    Alert.alert(`Delete ${group.name}?`, "The group chat and its history are deleted. The bots stay.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void deleteGroup(session, group.id)
            .then(() => {
              removeGroup(group.id);
              navigation.popToTop();
            })
            .catch((cause: unknown) => Alert.alert("Couldn't delete the group chat", errorText(cause)));
        },
      },
    ]);
  };

  return (
    <Screen>
      <View style={detailStyles.topBar}>
        <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
      </View>
      <ScrollView contentContainerStyle={detailStyles.content}>
        <View style={detailStyles.identity}>
          <GroupAvatar group={group} bots={bots} session={session} size={112} />
          <Text style={detailStyles.name}>{group.name}</Text>
          <Text style={styles.muted}>{responderHint(group, members)}</Text>
          <Pressable accessibilityRole="button" onPress={() => { setName(group.name); setError(""); setEditing("name"); }} style={detailStyles.edit}>
            <Text style={detailStyles.editText}>Rename</Text>
          </Pressable>
        </View>

        {!group.dm && (
          <View>
            <SectionLabel>Who answers</SectionLabel>
            <Card>
              {RESPONDERS.map((option) => (
                <Row
                  key={option.kind}
                  title={option.kind === "member" && group.defaultResponder.kind === "member"
                    ? `Lead: ${members.find((bot) => group.defaultResponder.kind === "member" && bot.id === group.defaultResponder.botId)?.name ?? "a bot"}`
                    : option.title}
                  subtitle={option.subtitle}
                  disabled={!admin || saving || group.working}
                  onPress={() => (option.kind === "member" ? setEditing("responder") : setResponder(option.kind))}
                  leading={<Icon name={group.defaultResponder.kind === option.kind ? "radio-button-on" : "radio-button-off"} size={20} color={group.defaultResponder.kind === option.kind ? colors.accent : colors.muted} />}
                  chevron={option.kind === "member"}
                />
              ))}
            </Card>
            {!admin && <Note>Sign in with your GMI key on this phone to change this.</Note>}
          </View>
        )}

        <View>
          <SectionLabel>{`Members · ${members.length}`}</SectionLabel>
          <Card>
            {members.map((bot) => {
              const held = Boolean(group.holds?.[bot.id]);
              return (
                <Row
                  key={bot.id}
                  title={bot.name}
                  subtitle={held ? "Paused in this chat" : group.busyBotId === bot.id ? "Answering now…" : bot.title || undefined}
                  leading={<BotAvatar bot={bot} session={session} size={34} />}
                  toggle={!group.dm && members.length > 1 && admin ? { value: !held, onChange: () => void toggleHold(bot) } : undefined}
                  onPress={() => navigation.navigate("Bot", { botId: bot.id })}
                />
              );
            })}
            {!group.dm && admin && (
              <Row icon="person-add-outline" title="Add or remove bots" onPress={() => { setPicked(group.memberIds); setError(""); setEditing("members"); }} />
            )}
          </Card>
          {!group.dm && members.length > 1 && <Note>Switch a bot off to pause it in this chat; mention it again to bring it back.</Note>}
        </View>

        {!group.dm && (
          <View>
            <SectionLabel>Instructions for this group</SectionLabel>
            <Card>
              <Row
                title={group.bulletin.trim() ? group.bulletin.trim().split("\n")[0]! : "Add shared instructions"}
                subtitle={group.bulletin.trim() ? "Every bot reads these in this chat" : "For example: who owns what, tone, deadlines"}
                onPress={() => { setBulletin(group.bulletin); setError(""); setEditing("bulletin"); }}
              />
            </Card>
          </View>
        )}

        <View>
          <SectionLabel>How it works</SectionLabel>
          <Card>
            <Row icon="at-outline" title="@mention a bot to bring it in" subtitle="A bot that @mentions another one hands over to it — one hop, so they don't loop." />
            {!group.dm ? <Row icon="flag-outline" title="Team goal" subtitle="Turn on Team goal in the composer: a lead bot assigns turns to the others until the goal is done (up to 13 turns)." /> : null}
            <Row icon="pause-circle-outline" title="Say “stop @Name”" subtitle="Pauses one bot while the rest keep going." />
          </Card>
        </View>

        {admin && (
          <Card>
            <Row title="Delete group chat" destructive onPress={remove} chevron={false} />
          </Card>
        )}
      </ScrollView>

      <Modal visible={editing !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setEditing(null)}>
        <View style={[styles.screen, { paddingTop: 12 }]}>
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
            <View style={detailStyles.sheetHeader}>
              <CircleButton icon="close" accessibilityLabel="Cancel" onPress={() => setEditing(null)} />
              <Text style={detailStyles.sheetTitle}>
                {editing === "name" ? "Rename" : editing === "bulletin" ? "Instructions" : editing === "members" ? "Members" : "Lead bot"}
              </Text>
              <View style={{ width: 50 }} />
            </View>
            <ScrollView contentContainerStyle={detailStyles.sheetBody} keyboardShouldPersistTaps="handled">
              {editing === "name" && (
                <>
                  <TextInput style={styles.input} value={name} onChangeText={setName} maxLength={100} placeholder="Group chat name" placeholderTextColor={colors.muted} autoFocus />
                  <Button label="Save" primary loading={saving} disabled={!name.trim()} onPress={() => void save({ name: name.trim() })} />
                </>
              )}
              {editing === "bulletin" && (
                <>
                  <TextInput
                    style={[styles.input, { minHeight: 180, textAlignVertical: "top" }]}
                    value={bulletin}
                    onChangeText={setBulletin}
                    maxLength={12000}
                    multiline
                    placeholder="What every bot in this chat should know"
                    placeholderTextColor={colors.muted}
                  />
                  <Button label="Save" primary loading={saving} onPress={() => void save({ bulletin })} />
                </>
              )}
              {editing === "members" && (
                <>
                  <Card>
                    {candidates.map((bot) => {
                      const on = picked.includes(bot.id);
                      return (
                        <Row
                          key={bot.id}
                          title={bot.name}
                          subtitle={bot.title || undefined}
                          leading={<BotAvatar bot={bot} session={session} size={32} />}
                          onPress={() => { tap(); setPicked(on ? picked.filter((id) => id !== bot.id) : [...picked, bot.id]); }}
                          chevron={false}
                          value={on ? "✓" : undefined}
                        />
                      );
                    })}
                  </Card>
                  <Button label={`Save · ${picked.length} ${picked.length === 1 ? "bot" : "bots"}`} primary loading={saving} disabled={picked.length === 0} onPress={() => void save({ memberIds: picked })} />
                </>
              )}
              {editing === "responder" && (
                <Card>
                  {members.map((bot) => (
                    <Row key={bot.id} title={bot.name} leading={<BotAvatar bot={bot} session={session} size={32} />} onPress={() => setResponder("member", bot.id)} chevron={false} />
                  ))}
                </Card>
              )}
              {!!error && <Text style={styles.error}>{error}</Text>}
            </ScrollView>
          </KeyboardAvoidingView>
        </View>
      </Modal>
    </Screen>
  );
}

const detailStyles = StyleSheet.create({
  topBar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 18, paddingTop: 4, paddingBottom: 6 },
  content: { paddingHorizontal: 20, paddingBottom: 48, gap: 22 },
  identity: { alignItems: "center", gap: 10, paddingTop: 6 },
  name: { color: colors.text, fontSize: 25, fontWeight: "700", textAlign: "center", marginTop: 6 },
  edit: { backgroundColor: colors.raised, borderRadius: 20, paddingHorizontal: 20, paddingVertical: 9, borderWidth: 1, borderColor: "#ffffff14", marginTop: 4 },
  editText: { color: colors.text, fontSize: 16, fontWeight: "500" },
  sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingBottom: 8 },
  sheetTitle: { color: colors.text, fontSize: 17, fontWeight: "600" },
  sheetBody: { padding: 20, gap: 14 },
});
