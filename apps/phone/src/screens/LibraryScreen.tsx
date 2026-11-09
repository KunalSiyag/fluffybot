import { File as ExpoFile, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { attachmentUrl, authHeaders, downloadMessageFile } from "../api";
import { Button } from "../components/Buttons";
import { Icon, type IconName } from "../components/Icon";
import { EmptyState, Group, Note, SectionLabel } from "../components/List";
import { COLUMN_WIDTH, Screen } from "../components/Screen";
import { TitleHeader } from "../computer/TitleHeader";
import type { ScreenProps } from "../navigation";
import { errorText, loadOlder, useBot, useSession, useThread } from "../store";
import { colors, fonts } from "../theme";
import { formatInboxTime } from "../time";
import type { Bot, Message, MessageAttachment, Session } from "../types";

type SharedAttachment = Extract<MessageAttachment, { kind: "image" | "file" }>;

interface SharedFile {
  key: string;
  messageId: string;
  attachment: SharedAttachment;
  name: string;
  at: Message["at"];
  thumbnail: string | null;
}

type ChangeKind = "added" | "changed" | "deleted";

interface Change {
  path: string;
  kind: ChangeKind;
}

const GRID_COLUMNS = 3;
const GRID_GAP = 6;
const PAGE_PADDING = 16;
const CHANGE_LIMIT = 30;
const PREVIEWABLE_NAME = /^[A-Za-z0-9-]+\.(png|jpg|gif|webp)$/;

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function sharedFiles(session: Session, messages: Message[]): SharedFile[] {
  const files: SharedFile[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    for (const [position, attachment] of (message.attachments ?? []).entries()) {
      if (attachment.kind !== "image" && attachment.kind !== "file") continue;
      const name = attachment.name?.trim() || baseName(attachment.path) || "Attachment";
      const previewable = attachment.kind === "image" && PREVIEWABLE_NAME.test(baseName(attachment.path));
      files.push({
        key: `${message.id}:${position}:${attachment.path}`,
        messageId: message.id,
        attachment,
        name,
        at: message.at,
        thumbnail: previewable ? attachmentUrl(session, attachment.path) : null,
      });
    }
  }
  return files;
}

function recentChanges(messages: Message[]): Change[] {
  const seen = new Set<string>();
  const changes: Change[] = [];
  for (let index = messages.length - 1; index >= 0 && changes.length < CHANGE_LIMIT; index -= 1) {
    const files = messages[index]?.digest?.files;
    if (!files) continue;
    const reported: Change[] = [
      ...files.deleted.map((path) => ({ path, kind: "deleted" as const })),
      ...files.changed.map((path) => ({ path, kind: "changed" as const })),
      ...files.added.map((path) => ({ path, kind: "added" as const })),
    ];
    for (const change of reported) {
      if (seen.has(change.path)) continue;
      seen.add(change.path);
      changes.push(change);
      if (changes.length >= CHANGE_LIMIT) break;
    }
  }
  return changes;
}

function localFileName(file: SharedFile): string {
  const name = file.name.replace(/[/\\\x00-\x1f]/g, "_").replace(/^\.+$/, "");
  return `${file.messageId.replace(/[^\w-]/g, "_")}-${name || "attachment"}`;
}

function fileIcon(file: SharedFile): IconName {
  if (file.attachment.kind === "image") return "image-outline";
  const mime = file.attachment.mime;
  if (mime.startsWith("video/")) return "videocam-outline";
  if (mime.startsWith("audio/")) return "musical-notes-outline";
  if (mime === "application/pdf") return "document-text-outline";
  if (/zip|tar|gzip|compressed/.test(mime)) return "archive-outline";
  if (/^text\/|json|javascript|xml|yaml|csv/.test(mime)) return "code-slash-outline";
  return "document-outline";
}

const CHANGE_ICONS: Record<ChangeKind, { icon: IconName; color: string; label: string }> = {
  added: { icon: "add-circle-outline", color: colors.accent, label: "Added" },
  changed: { icon: "create-outline", color: colors.warning, label: "Changed" },
  deleted: { icon: "remove-circle-outline", color: colors.danger, label: "Deleted" },
};

export function LibraryScreen({ route }: ScreenProps<"Library">) {
  const bot = useBot(route.params.botId);
  const session = useSession();
  if (!bot || !session) {
    return (
      <Screen>
        <TitleHeader title="Library" />
        <EmptyState icon="alert-circle-outline" title="This bot is no longer here" />
      </Screen>
    );
  }
  return <Library bot={bot} session={session} />;
}

function Library({ bot, session }: { bot: Bot; session: Session }) {
  const thread = useThread(bot.threadId);
  const messages = thread.messages.length > 0 ? thread.messages : bot.messages ?? [];
  const hasMore = thread.messages.length > 0 && thread.hasMore;
  const files = useMemo(() => sharedFiles(session, messages), [session, messages]);
  const images = files.filter((file) => file.thumbnail);
  const documents = files.filter((file) => !file.thumbnail);
  const changes = useMemo(() => recentChanges(messages), [messages]);
  const [downloading, setDownloading] = useState<ReadonlySet<string>>(new Set());
  const [shared, setShared] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const columnWidth = Math.min(width - insets.left - insets.right, COLUMN_WIDTH);
  const tile = Math.floor((columnWidth - PAGE_PADDING * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS);

  const share = async (file: SharedFile) => {
    if (downloading.has(file.key)) return;
    setDownloading((current) => new Set(current).add(file.key));
    setErrors((current) => {
      const next = { ...current };
      delete next[file.key];
      return next;
    });
    try {
      const result = await downloadMessageFile(session, bot.threadId, file.messageId, file.attachment.path);
      if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing is not available on this device.");
      const destination = new ExpoFile(Paths.cache, "downloads", localFileName(file));
      destination.create({ intermediates: true, overwrite: true });
      await destination.write(result.bytes);
      await Sharing.shareAsync(destination.uri, {
        mimeType: result.mimeType ?? file.attachment.mime,
        dialogTitle: `Share ${file.name}`,
      });
      setShared((current) => new Set(current).add(file.key));
    } catch (cause) {
      setErrors((current) => ({ ...current, [file.key]: errorText(cause) }));
    } finally {
      setDownloading((current) => {
        const next = new Set(current);
        next.delete(file.key);
        return next;
      });
    }
  };

  const older = async () => {
    if (loadingOlder) return;
    setLoadingOlder(true);
    setOlderError("");
    try {
      await loadOlder(bot.threadId);
    } catch (cause) {
      setOlderError(errorText(cause));
    } finally {
      setLoadingOlder(false);
    }
  };

  const imageErrors = images.filter((file) => errors[file.key]);
  const empty = files.length === 0 && changes.length === 0;

  return (
    <Screen>
      <TitleHeader title="Library" subtitle={bot.name} />
      <ScrollView contentContainerStyle={[libraryStyles.content, { paddingBottom: insets.bottom + 28 }]}>
        {empty && (
          <EmptyState
            icon="folder-open-outline"
            title="Nothing here yet"
            body={hasMore
              ? "No files in the recent messages. Load older messages to look further back."
              : `Images and files from your conversation with ${bot.name} show up here.`}
          />
        )}

        {images.length > 0 && (
          <View style={libraryStyles.section}>
            <SectionLabel>Images</SectionLabel>
            <View style={libraryStyles.grid}>
              {images.map((file) => {
                const busy = downloading.has(file.key);
                return (
                  <Pressable
                    key={file.key}
                    accessibilityRole="button"
                    accessibilityLabel={`Share ${file.name}`}
                    accessibilityState={{ busy, disabled: busy }}
                    disabled={busy}
                    onPress={() => void share(file)}
                    style={({ pressed }) => [
                      libraryStyles.tile,
                      { width: tile, height: tile },
                      pressed && libraryStyles.pressed,
                      !!errors[file.key] && libraryStyles.tileError,
                    ]}
                  >
                    <Image
                      source={{ uri: file.thumbnail ?? "", headers: authHeaders(session) }}
                      style={libraryStyles.thumbnail}
                      resizeMode="cover"
                    />
                    {busy && (
                      <View style={libraryStyles.tileBusy}>
                        <ActivityIndicator color={colors.text} />
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
            {imageErrors.map((file) => (
              <Text key={file.key} style={libraryStyles.error} numberOfLines={2}>{`${file.name}: ${errors[file.key]}`}</Text>
            ))}
          </View>
        )}

        {documents.length > 0 && (
          <View style={libraryStyles.section}>
            <SectionLabel>Files</SectionLabel>
            <Group>
              {documents.map((file) => {
                const busy = downloading.has(file.key);
                const failure = errors[file.key];
                const when = formatInboxTime(file.at);
                return (
                  <Pressable
                    key={file.key}
                    accessibilityRole="button"
                    accessibilityLabel={`Download and share ${file.name}`}
                    accessibilityState={{ busy, disabled: busy }}
                    disabled={busy}
                    onPress={() => void share(file)}
                    style={({ pressed }) => [libraryStyles.fileRow, pressed && { backgroundColor: colors.pressed }]}
                  >
                    <View style={libraryStyles.fileIcon}>
                      <Icon name={fileIcon(file)} size={20} color={colors.secondary} />
                    </View>
                    <View style={libraryStyles.fileText}>
                      <Text style={libraryStyles.fileName} numberOfLines={1}>{file.name}</Text>
                      {failure
                        ? <Text style={libraryStyles.fileError} numberOfLines={2}>{failure}</Text>
                        : <Text style={libraryStyles.fileMeta} numberOfLines={1}>{busy ? "Downloading…" : when || "Attachment"}</Text>}
                    </View>
                    {busy
                      ? <ActivityIndicator size="small" color={colors.muted} />
                      : <Icon name={shared.has(file.key) ? "share-outline" : "download-outline"} size={20} color={colors.muted} />}
                  </Pressable>
                );
              })}
            </Group>
          </View>
        )}

        {changes.length > 0 && (
          <View style={libraryStyles.section}>
            <SectionLabel>Recent changes</SectionLabel>
            <Group>
              {changes.map((change) => {
                const look = CHANGE_ICONS[change.kind];
                return (
                  <View key={change.path} style={libraryStyles.changeRow}>
                    <Icon name={look.icon} size={18} color={look.color} />
                    <Text style={libraryStyles.changePath} numberOfLines={2}>{change.path}</Text>
                    <Text style={libraryStyles.changeKind}>{look.label}</Text>
                  </View>
                );
              })}
            </Group>
            <Note>Paths the bot reported changing. They are read-only here.</Note>
          </View>
        )}

        {hasMore && (
          <Button
            label={loadingOlder ? "Loading…" : "Load older messages"}
            onPress={() => void older()}
            loading={loadingOlder}
            style={libraryStyles.older}
          />
        )}
        {!!olderError && <Text style={libraryStyles.error}>{olderError}</Text>}
      </ScrollView>
    </Screen>
  );
}

const libraryStyles = StyleSheet.create({
  content: { paddingHorizontal: PAGE_PADDING, gap: 22 },
  section: { gap: 2 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP },
  tile: { borderRadius: 14, overflow: "hidden", backgroundColor: colors.surface },
  tileError: { borderWidth: 2, borderColor: colors.danger },
  thumbnail: { width: "100%", height: "100%" },
  tileBusy: {
    position: "absolute",
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#00000080",
  },
  pressed: { opacity: 0.75 },
  error: { color: colors.danger, fontSize: 13, lineHeight: 18, marginTop: 8, marginHorizontal: 4 },
  fileRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 10 },
  fileIcon: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.raised },
  fileText: { flex: 1, minWidth: 0 },
  fileName: { color: colors.text, fontSize: 16 },
  fileMeta: { color: colors.muted, fontSize: 13, marginTop: 2 },
  fileError: { color: colors.danger, fontSize: 13, lineHeight: 18, marginTop: 2 },
  changeRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  changePath: { flex: 1, color: colors.text, fontFamily: fonts.mono, fontSize: 12.5, lineHeight: 18 },
  changeKind: { color: colors.muted, fontSize: 12 },
  older: { borderRadius: 22 },
});
