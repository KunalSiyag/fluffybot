import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useState } from "react";
import {
  ActionSheetIOS,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { createTask, deleteBot, deleteTask, exportThread, loadRoutines, loadSlackManagement, patchBot, patchBotProfile } from "../api";
import { BotAvatar } from "../components/Avatar";
import { Button, CircleButton, tap } from "../components/Buttons";
import { EmptyState, Group, Note, Row, SectionLabel } from "../components/List";
import { Screen } from "../components/Screen";
import { KeyboardAvoid } from "../components/KeyboardAvoid";
import { useComputerStatus } from "../computer/status";
import type { ScreenProps } from "../navigation";
import { errorText, isAdmin, mergeBot, removeBot, requireSession, useApp, useBot, useSession } from "../store";
import { colors, styles } from "../theme";
import { formatInboxTime } from "../time";
import { instructionsPreview } from "./bot/InstructionsScreen";
import { approvalLabel } from "./bot/PermissionsScreen";
import { BotEmail } from "./bot/BotEmail";

export function BotScreen({ navigation, route }: ScreenProps<"Bot">) {
  const { botId } = route.params;
  const session = useSession();
  const bot = useBot(botId);
  const admin = useApp(isAdmin);
  const computer = useComputerStatus(botId);
  const [routinesOn, setRoutinesOn] = useState<number | null>(null);
  const [slackUrl, setSlackUrl] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState<string | null>(null);

  const refreshComputer = computer.refresh;
  useFocusEffect(useCallback(() => {
    if (!session) return;
    let cancelled = false;
    refreshComputer();
    void loadRoutines(session)
      .then((routines) => { if (!cancelled) setRoutinesOn(routines.filter((routine) => routine.botId === botId && routine.enabled).length); })
      .catch(() => { if (!cancelled) setRoutinesOn(null); });
    void loadSlackManagement(session, botId)
      .then((result) => { if (!cancelled) setSlackUrl(result.available && result.managementUrl ? result.managementUrl : null); })
      .catch(() => { if (!cancelled) setSlackUrl(null); });
    return () => { cancelled = true; };
  }, [session, botId, refreshComputer]));

  if (!session || !bot) {
    return (
      <Screen>
        <View style={botStyles.topBar}>
          <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
        </View>
        <EmptyState title="This bot is no longer here" icon="cloud-offline-outline" />
      </Screen>
    );
  }

  const tasks = (bot.tasks ?? []).filter((task) => !task.archivedAt && !task.routineRunId);

  const startEdit = () => {
    tap();
    setName(bot.name);
    setTitle(bot.title ?? "");
    setDescription(bot.description ?? "");
    setError("");
    setEditing(true);
  };

  const save = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setError("");
    try {
      mergeBot(await patchBotProfile(session, bot.id, { name: name.trim(), title: title.trim(), description: description.trim() }));
      setEditing(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  const setNotifications = async (value: boolean) => {
    mergeBot({ ...bot, notifications: value });
    try {
      mergeBot(await patchBotProfile(session, bot.id, { notifications: value }));
    } catch (cause) {
      mergeBot({ ...bot, notifications: !value });
      Alert.alert("Couldn't change notifications", errorText(cause));
    }
  };

  const setChief = async (value: boolean) => {
    try {
      mergeBot(await patchBot(session, bot.id, { chiefOfStaff: value }));
    } catch (cause) {
      Alert.alert("Couldn't change the Chief of Staff", errorText(cause));
    }
  };

  const setFallback = async (value: boolean) => {
    mergeBot({ ...bot, fallbackOnFailure: value });
    try {
      mergeBot(await patchBot(session, bot.id, { fallbackOnFailure: value }));
    } catch (cause) {
      mergeBot({ ...bot, fallbackOnFailure: !value });
      Alert.alert("Couldn't change the fallback setting", errorText(cause));
    }
  };

  const setShown = async (value: boolean) => {
    try {
      mergeBot(await patchBot(session, bot.id, { sidebarHidden: !value }));
    } catch (cause) {
      Alert.alert(`Couldn't change ${bot.name}`, errorText(cause));
    }
  };

  const newChat = async () => {
    setWorking("new");
    try {
      const result = await createTask(requireSession(), bot.id);
      mergeBot(result.bot);
      navigation.navigate("Chat", { botId: bot.id, threadId: result.task.threadId });
    } catch (cause) {
      Alert.alert("Couldn't start a chat", errorText(cause));
    } finally {
      setWorking(null);
    }
  };

  const share = async () => {
    try {
      const markdown = await exportThread(session, bot.threadId);
      await Share.share({ title: bot.name, message: markdown });
    } catch (cause) {
      Alert.alert("Couldn't share this chat", errorText(cause));
    }
  };

  const removeChat = (threadId: string, label: string) => {
    Alert.alert("Delete this chat?", label, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void deleteTask(session, bot.id, threadId)
            .then((updated) => mergeBot(updated))
            .catch((cause: unknown) => Alert.alert("Couldn't delete the chat", errorText(cause)));
        },
      },
    ]);
  };

  const confirmDelete = () => {
    Alert.alert(`Delete ${bot.name}?`, "Its chats, routines and files go with it. This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void deleteBot(session, bot.id)
            .then(() => {
              removeBot(bot.id);
              navigation.popToTop();
            })
            .catch((cause: unknown) => Alert.alert("Couldn't delete the bot", errorText(cause)));
        },
      },
    ]);
  };

  const more = () => {
    const actions: Array<{ label: string; run: () => void; destructive?: boolean }> = [
      { label: "New chat", run: () => void newChat() },
      {
        label: bot.pinned ? "Unpin" : "Pin to top",
        run: () => void patchBot(session, bot.id, { pinned: !bot.pinned }).then(mergeBot).catch((cause: unknown) => Alert.alert("Couldn't pin", errorText(cause))),
      },
      ...(admin && !bot.defaultBot ? [{ label: "Delete bot", run: confirmDelete, destructive: true }] : []),
    ];
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...actions.map((action) => action.label), "Cancel"],
          cancelButtonIndex: actions.length,
          destructiveButtonIndex: actions.findIndex((action) => action.destructive),
        },
        (index) => actions[index]?.run(),
      );
    } else {
      Alert.alert(bot.name, undefined, [
        ...actions.map((action) => ({ text: action.label, onPress: action.run, style: action.destructive ? ("destructive" as const) : ("default" as const) })),
        { text: "Cancel", style: "cancel" as const },
      ]);
    }
  };

  return (
    <Screen>
      <View style={botStyles.topBar}>
        <CircleButton icon="chevron-back" accessibilityLabel="Back" onPress={() => navigation.goBack()} />
        <View style={botStyles.topRight}>
          <CircleButton icon="share-outline" accessibilityLabel="Share chat" onPress={() => void share()} />
          <CircleButton icon="ellipsis-horizontal" accessibilityLabel="More" onPress={more} />
        </View>
      </View>
      <ScrollView contentContainerStyle={botStyles.content}>
        <View style={botStyles.identity}>
          <BotAvatar bot={bot} session={session} size={128} mood={bot.activity === "waiting-on-you" ? "alert" : bot.busy ? "working" : "idle"} playful />
          <Text style={botStyles.name}>{bot.title ? `${bot.name} · ${bot.title}` : bot.name}</Text>
          {!!bot.description && <Text style={botStyles.description} numberOfLines={3}>{bot.description}</Text>}
          <Pressable accessibilityRole="button" onPress={startEdit} style={({ pressed }) => [botStyles.edit, pressed && { backgroundColor: colors.pressed }]}>
            <Text style={botStyles.editText}>Edit</Text>
          </Pressable>
        </View>

        <Group>
          <Row icon="folder-open-outline" title="Library" onPress={() => navigation.navigate("Library", { botId })} />
          <Row icon="desktop-outline" title="Computer" value={computer.label} onPress={() => navigation.navigate("Computer", { botId })} />
          <Row icon="globe-outline" title="Browser" value="Watch or take control" onPress={() => navigation.navigate("Browser", { botId })} />
        </Group>

        <View>
          <SectionLabel>Configure bot</SectionLabel>
          <Group>
            <Row
              icon="document-text-outline"
              title="Instructions"
              subtitle={instructionsPreview(bot.soul)}
              value={bot.soul?.trim() ? undefined : "Add"}
              onPress={() => navigation.navigate("Instructions", { botId })}
            />
            <Row icon="time-outline" title="Routines" value={routinesOn === null ? undefined : routinesOn > 0 ? `${routinesOn} on` : "Off"} onPress={() => navigation.navigate("Routines", { botId })} />
            <Row icon="shield-checkmark-outline" title="Permissions" value={approvalLabel(bot.approvalMode, bot.autoApprove)} onPress={() => navigation.navigate("Permissions", { botId })} />
            <Row icon="hardware-chip-outline" title="Model" value={bot.modelSelection?.model ?? "Choose"} onPress={() => navigation.navigate("Model", { botId, threadId: bot.threadId })} />
            {admin ? (
              <Row
                icon="star-outline"
                title="Chief of Staff"
                subtitle="Coordinates your other bots, gets their escalations and a daily brief, and sits at the top of your inbox."
                toggle={{ value: Boolean(bot.chiefOfStaff), onChange: (value) => void setChief(value) }}
              />
            ) : null}
            {slackUrl ? <Row icon="logo-slack" title="Add to Slack" onPress={() => void Linking.openURL(slackUrl)} /> : null}
          </Group>
        </View>

        {admin && session ? <BotEmail session={session} botId={botId} botName={bot.name} /> : null}

        <View>
          <SectionLabel>Chats</SectionLabel>
          <Group>
            <Row icon="add-circle-outline" title="New chat" loading={working === "new"} onPress={() => void newChat()} chevron={false} />
            {tasks.slice(0, 12).map((task) => (
              <Pressable
                key={task.threadId}
                accessibilityRole="button"
                onPress={() => navigation.navigate("Chat", { botId, threadId: task.threadId })}
                onLongPress={() => removeChat(task.threadId, task.title || "Untitled chat")}
                style={({ pressed }) => [botStyles.task, pressed && { backgroundColor: colors.pressed }]}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[botStyles.taskTitle, task.threadId === bot.threadId && { fontWeight: "600" }]} numberOfLines={1}>{task.title || "Untitled chat"}</Text>
                  <Text style={botStyles.taskMeta} numberOfLines={1}>
                    {task.busy ? "Working…" : task.activity === "waiting-on-you" ? "Waiting for you" : formatInboxTime(task.updatedAt)}
                  </Text>
                </View>
                {task.unread && <View style={botStyles.dot} />}
              </Pressable>
            ))}
          </Group>
          {tasks.length > 1 && <Note>Touch and hold a chat to delete it.</Note>}
        </View>

        <View>
          <Group>
            <Row title="Notifications" toggle={{ value: bot.notifications !== false, onChange: (value) => void setNotifications(value) }} />
          </Group>
          <Note>Get notified when this bot finishes or is waiting for you.</Note>
        </View>

        <View>
          <Group>
            <Row
              title="Fall back to another AI"
              disabled={!admin}
              toggle={{ value: bot.fallbackOnFailure !== false, onChange: (value) => void setFallback(value), disabled: !admin }}
            />
          </Group>
          <Note>When this bot's AI is out of credit, signed out or at its limit, its work carries on with another connected AI. The chat says when it does.</Note>
        </View>

        {bot.defaultBot ? (
          <View>
            <Group>
              <Row title="Show in inbox" toggle={{ value: !bot.sidebarHidden, onChange: (value) => void setShown(value) }} />
            </Group>
            <Note>{`${bot.name} is your built-in helper, so it can't be deleted — hide it instead. Search for it to bring it back.`}</Note>
          </View>
        ) : (
          <View>
            <Group>
              <Row title="Delete bot" destructive chevron={false} disabled={!admin} onPress={confirmDelete} />
            </Group>
            {!admin && <Note>Sign in with your GMI key on this phone to delete bots.</Note>}
          </View>
        )}
      </ScrollView>

      <Modal visible={editing} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setEditing(false)}>
        <View style={[styles.screen, { paddingTop: 12 }]}>
          <KeyboardAvoid>
            <View style={botStyles.sheetHeader}>
              <CircleButton icon="close" accessibilityLabel="Cancel" onPress={() => setEditing(false)} />
              <Text style={botStyles.sheetTitle}>Edit bot</Text>
              <View style={{ width: 50 }} />
            </View>
            <ScrollView contentContainerStyle={botStyles.sheetBody} keyboardShouldPersistTaps="handled">
              <View style={{ alignItems: "center", marginBottom: 6 }}>
                <BotAvatar bot={bot} session={session} size={88} />
              </View>
              <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="Name" placeholderTextColor={colors.muted} maxLength={80} />
              <TextInput style={styles.input} value={title} onChangeText={setTitle} placeholder="Role, shown next to the name (optional)" placeholderTextColor={colors.muted} maxLength={60} />
              <TextInput
                style={[styles.input, { minHeight: 110, textAlignVertical: "top" }]}
                value={description}
                onChangeText={setDescription}
                placeholder="A short description, shown to you and other bots"
                placeholderTextColor={colors.muted}
                multiline
                maxLength={600}
              />
              <Note>How the bot should work belongs in Instructions, on the bot's page.</Note>
              {!!error && <Text style={styles.error}>{error}</Text>}
              <Button label="Save" primary loading={saving} disabled={!name.trim()} onPress={() => void save()} />
            </ScrollView>
          </KeyboardAvoid>
        </View>
      </Modal>
    </Screen>
  );
}

const botStyles = StyleSheet.create({
  topBar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 18, paddingTop: 4, paddingBottom: 6 },
  topRight: { flexDirection: "row", gap: 12 },
  content: { paddingHorizontal: 20, paddingBottom: 48, gap: 22 },
  identity: { alignItems: "center", gap: 12, paddingTop: 8 },
  name: { color: colors.text, fontSize: 26, lineHeight: 32, fontWeight: "700", textAlign: "center", marginTop: 6 },
  description: { color: colors.muted, fontSize: 15, lineHeight: 21, textAlign: "center" },
  edit: { backgroundColor: colors.raised, borderRadius: 20, paddingHorizontal: 20, paddingVertical: 9, borderWidth: 1, borderColor: colors.edge },
  editText: { color: colors.text, fontSize: 16, fontWeight: "500" },
  task: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingVertical: 12, minHeight: 60 },
  taskTitle: { color: colors.text, fontSize: 16.5 },
  taskMeta: { color: colors.muted, fontSize: 13.5, marginTop: 2 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.accent },
  sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingBottom: 8 },
  sheetTitle: { color: colors.text, fontSize: 17, fontWeight: "600" },
  sheetBody: { padding: 20, gap: 14 },
});
