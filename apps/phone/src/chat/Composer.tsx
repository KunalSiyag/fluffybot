import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useRef, useState } from "react";
import { ActionSheetIOS, ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { attachmentTag, IMAGE_UPLOAD_MIMES, randomId, uploadAttachment, type UploadedFile } from "../api";
import { Mascot } from "../components/Avatar";
import { tap } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { errorText } from "../store";
import { colors } from "../theme";
import type { Bot, Message, Session } from "../types";

export interface SendResult { message?: Message; threadId?: string; queued?: boolean }

interface Pending {
  key: string;
  name: string;
  mime: string;
  uri: string;
  image: boolean;
  uploaded: UploadedFile | null;
  error: string;
}

function extensionMime(name: string, fallback: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const known: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", mp4: "video/mp4", mov: "video/quicktime", m4a: "audio/mp4", mp3: "audio/mpeg" };
  return known[ext] ?? fallback;
}

export function Composer({
  session,
  placeholder,
  busy,
  onSend,
  onStop,
  onError,
  members,
  allowGoal = false,
}: {
  session: Session;
  placeholder: string;
  busy: boolean;
  onSend: (text: string, sendId: string, mode: "chat" | "goal") => Promise<SendResult>;
  onStop: () => Promise<void>;
  onError: (message: string) => void;
  members?: Bot[];
  allowGoal?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [goal, setGoal] = useState(false);
  const [files, setFiles] = useState<Pending[]>([]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const sendKey = useRef<{ text: string; sendId: string } | null>(null);

  const upload = async (pending: Pending) => {
    try {
      const uploaded = await uploadAttachment(session, { uri: pending.uri, mime: pending.mime, name: pending.name });
      setFiles((current) => current.map((file) => (file.key === pending.key ? { ...file, uploaded } : file)));
    } catch (cause) {
      setFiles((current) => current.map((file) => (file.key === pending.key ? { ...file, error: errorText(cause) } : file)));
    }
  };

  const add = (items: Array<{ uri: string; name: string; mime: string }>) => {
    const next = items.map((item) => {
      const mime = extensionMime(item.name, item.mime);
      return { key: randomId(10), name: item.name, mime, uri: item.uri, image: IMAGE_UPLOAD_MIMES.test(mime), uploaded: null, error: "" };
    });
    setFiles((current) => [...current, ...next]);
    for (const pending of next) void upload(pending);
  };

  const pickImages = async (camera: boolean) => {
    const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      onError(camera ? "Allow camera access to take a photo." : "Allow photo access to attach pictures.");
      return;
    }
    const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.85, allowsMultipleSelection: !camera, selectionLimit: 6 };
    const result = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
    if (result.canceled) return;
    add(result.assets.map((asset, index) => ({
      uri: asset.uri,
      name: asset.fileName?.replace(/\.(heic|heif)$/i, ".jpg") ?? `photo-${index + 1}.jpg`,
      mime: asset.mimeType && IMAGE_UPLOAD_MIMES.test(asset.mimeType) ? asset.mimeType : "image/jpeg",
    })));
  };

  const pickFiles = async () => {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return;
    add(result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, mime: asset.mimeType ?? "application/octet-stream" })));
  };

  const openMenu = () => {
    tap();
    const choices = ["Photo library", "Take photo", "File"] as const;
    const run = (index: number) => {
      if (index === 0) void pickImages(false);
      if (index === 1) void pickImages(true);
      if (index === 2) void pickFiles();
    };
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ options: [...choices, "Cancel"], cancelButtonIndex: 3 }, run);
    } else {
      Alert.alert("Attach", undefined, [
        ...choices.map((label, index) => ({ text: label, onPress: () => run(index) })),
        { text: "Cancel", style: "cancel" as const },
      ]);
    }
  };

  const uploading = files.some((file) => !file.uploaded && !file.error);
  const ready = files.filter((file) => file.uploaded);
  const canSend = (draft.trim().length > 0 || ready.length > 0) && !uploading && !sending;

  const send = async () => {
    if (!canSend) return;
    tap();
    const tags = ready.map((file) => attachmentTag({ ...file.uploaded!, name: file.name }, file.image));
    const text = [draft.trim(), ...tags].filter(Boolean).join("\n");
    if (!sendKey.current || sendKey.current.text !== text) sendKey.current = { text, sendId: randomId(24) };
    setSending(true);
    try {
      const result = await onSend(text, sendKey.current.sendId, goal ? "goal" : "chat");
      if (result.queued) onError("Queued — it goes in when the current turn finishes.");
      setDraft("");
      setFiles([]);
      setGoal(false);
      sendKey.current = null;
    } catch (cause) {
      onError(errorText(cause));
    } finally {
      setSending(false);
    }
  };

  const stop = async () => {
    tap();
    setStopping(true);
    try {
      await onStop();
    } catch (cause) {
      onError(errorText(cause));
    } finally {
      setStopping(false);
    }
  };

  const showStop = busy && !draft.trim() && files.length === 0;
  const mentionQuery = members ? draft.match(/(?:^|\s)@([\w.-]*)$/)?.[1] : undefined;
  const mentionOptions = mentionQuery === undefined || !members
    ? []
    : [
      ...members.filter((member) => member.name.toLowerCase().startsWith(mentionQuery.toLowerCase())).map((member) => ({ key: member.id, label: member.name, bot: member })),
      ...("everyone".startsWith(mentionQuery.toLowerCase()) ? [{ key: "everyone", label: "everyone", bot: null }] : []),
    ];

  const mention = (label: string) => {
    tap();
    setDraft((current) => current.replace(/@[\w.-]*$/, `@${label} `));
  };

  return (
    <View style={composerStyles.wrap}>
      {mentionOptions.length > 0 && (
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={composerStyles.files}>
          {mentionOptions.map((option) => (
            <Pressable key={option.key} accessibilityRole="button" onPress={() => mention(option.label)} style={composerStyles.mention}>
              {option.bot ? <Mascot color={option.bot.color} body={option.bot.mascotBody} faceColor={option.bot.mascotFaceColor} size={22} /> : <Icon name="people-outline" size={18} color={colors.secondary} />}
              <Text style={composerStyles.mentionText}>@{option.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {allowGoal && (
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: goal }} onPress={() => { tap(); setGoal(!goal); }} style={[composerStyles.goalChip, goal && composerStyles.goalChipOn]}>
          <Icon name="flag-outline" size={15} color={goal ? colors.background : colors.muted} />
          <Text style={[composerStyles.goalText, goal && { color: colors.background }]}>{goal ? "Team goal: the bots work it out together" : "Team goal"}</Text>
        </Pressable>
      )}
      {files.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={composerStyles.files}>
          {files.map((file) => (
            <View key={file.key} style={composerStyles.file}>
              {file.image ? <Image source={{ uri: file.uri }} style={composerStyles.thumb} /> : <Icon name="document-outline" size={20} color={colors.secondary} />}
              <View style={composerStyles.fileText}>
                <Text style={composerStyles.fileName} numberOfLines={1}>{file.name}</Text>
                <Text style={[composerStyles.fileState, !!file.error && { color: colors.danger }]} numberOfLines={1}>
                  {file.error || (file.uploaded ? "Ready" : "Uploading…")}
                </Text>
              </View>
              {!file.uploaded && !file.error ? <ActivityIndicator size="small" color={colors.muted} /> : null}
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${file.name}`} hitSlop={8} onPress={() => setFiles((current) => current.filter((item) => item.key !== file.key))}>
                <Icon name="close-circle" size={20} color={colors.muted} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      )}
      <View style={composerStyles.pill}>
        <Pressable accessibilityRole="button" accessibilityLabel="Attach" onPress={openMenu} style={({ pressed }) => [composerStyles.plus, pressed && { backgroundColor: colors.pressed }]}>
          <Icon name="add" size={26} color={colors.secondary} />
        </Pressable>
        <TextInput
          style={composerStyles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          multiline
          maxLength={100_000}
        />
        {showStop ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Stop" onPress={() => void stop()} disabled={stopping} style={[composerStyles.action, composerStyles.stop]}>
            {stopping ? <ActivityIndicator size="small" color={colors.background} /> : <View style={composerStyles.stopSquare} />}
          </Pressable>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Send" onPress={() => void send()} disabled={!canSend} style={[composerStyles.action, !canSend && composerStyles.actionIdle]}>
            {sending ? <ActivityIndicator size="small" color={colors.background} /> : <Icon name="arrow-up" size={22} color={canSend ? colors.background : colors.muted} />}
          </Pressable>
        )}
      </View>
    </View>
  );
}

const composerStyles = StyleSheet.create({
  mention: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.surface, borderRadius: 18, paddingHorizontal: 10, paddingVertical: 7 },
  mentionText: { color: colors.text, fontSize: 15 },
  goalChip: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.surface },
  goalChipOn: { backgroundColor: colors.text },
  goalText: { color: colors.muted, fontSize: 13.5, fontWeight: "500" },
  wrap: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 8, gap: 8 },
  files: { gap: 8, paddingHorizontal: 2 },
  file: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.surface, borderRadius: 14, padding: 8, maxWidth: 240 },
  thumb: { width: 36, height: 36, borderRadius: 8 },
  fileText: { flexShrink: 1, minWidth: 60 },
  fileName: { color: colors.text, fontSize: 13.5 },
  fileState: { color: colors.muted, fontSize: 12 },
  pill: { flexDirection: "row", alignItems: "flex-end", gap: 6, backgroundColor: colors.raised, borderRadius: 28, padding: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff18" },
  plus: { width: 42, height: 42, borderRadius: 21, backgroundColor: "#ffffff10", alignItems: "center", justifyContent: "center" },
  input: { flex: 1, color: colors.text, fontSize: 17, lineHeight: 22, maxHeight: 140, paddingHorizontal: 6, paddingTop: 10, paddingBottom: 10 },
  action: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.text, alignItems: "center", justifyContent: "center" },
  actionIdle: { backgroundColor: "#ffffff14" },
  stop: { backgroundColor: colors.text },
  stopSquare: { width: 14, height: 14, borderRadius: 3, backgroundColor: colors.background },
});
