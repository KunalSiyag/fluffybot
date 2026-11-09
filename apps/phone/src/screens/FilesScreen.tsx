import { File as ExpoFile, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { downloadMessageFile, loadOlderMessages } from "../api";
import { Button } from "../components/Buttons";
import { colors, styles } from "../theme";
import type { Bot, Message, MessageAttachment, Session } from "../types";

interface SharedFile {
  key: string;
  messageId: string;
  attachment: MessageAttachment;
  name: string;
}

interface FilesScreenProps {
  session: Session;
  bot: Bot;
  messages: Message[];
  hasMore: boolean;
  onBack: () => void;
  onOlder: (messages: Message[], hasMore: boolean) => void;
}

function attachmentName(attachment: MessageAttachment): string {
  return attachment.name?.trim() || attachment.path.split(/[\\/]/).pop() || "Attachment";
}

function sharedFiles(messages: Message[]): SharedFile[] {
  const files: SharedFile[] = [];
  for (const message of [...messages].reverse()) {
    for (const [index, attachment] of (message.attachments ?? []).entries()) {
      if (attachment.kind !== "image" && attachment.kind !== "file") continue;
      files.push({
        key: `${message.id}:${attachment.path}:${index}`,
        messageId: message.id,
        attachment,
        name: attachmentName(attachment),
      });
    }
  }
  return files;
}

function recentChangedFiles(messages: Message[], limit = 20): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  for (let index = messages.length - 1; index >= 0 && files.length < limit; index -= 1) {
    const digestFiles = messages[index]?.digest?.files;
    if (!digestFiles) continue;
    for (const path of digestFiles.deleted) seen.add(path);
    for (const path of [...digestFiles.added, ...digestFiles.changed]) {
      if (seen.has(path)) continue;
      seen.add(path);
      files.push(path);
      if (files.length >= limit) break;
    }
  }
  return files;
}

function localFileName(file: SharedFile): string {
  const name = file.name.replace(/[\/\\\x00-\x1f]/g, "_").replace(/^\.+$/, "");
  const messageId = file.messageId.replace(/[^\w-]/g, "_");
  return `${messageId}-${name || "attachment"}`;
}

export function FilesScreen({ session, bot, messages, hasMore, onBack, onOlder }: FilesScreenProps) {
  const files = useMemo(() => sharedFiles(messages), [messages]);
  const changed = useMemo(() => recentChangedFiles(messages), [messages]);
  const [downloading, setDownloading] = useState<Set<string>>(new Set());
  const [shared, setShared] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");

  const download = async (file: SharedFile) => {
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
      const message = cause instanceof Error ? cause.message : String(cause);
      setErrors((current) => ({ ...current, [file.key]: message }));
    } finally {
      setDownloading((current) => {
        const next = new Set(current);
        next.delete(file.key);
        return next;
      });
    }
  };

  const loadOlder = async () => {
    const before = messages[0]?.id;
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError("");
    try {
      const page = await loadOlderMessages(session, bot.threadId, before);
      onOlder(page.messages, page.hasMore);
    } catch (cause) {
      setOlderError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Button label="‹" accessibilityLabel="Back to bot details" onPress={onBack} style={fileStyles.back} />
        <View style={styles.headerText}>
          <Text style={styles.title}>Files</Text>
          <Text style={styles.subtitle} numberOfLines={1}>{bot.name}</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={fileStyles.content}>
        {hasMore && (
          <Button
            label={loadingOlder ? "Loading…" : "Load older messages"}
            onPress={() => void loadOlder()}
            disabled={loadingOlder}
            style={fileStyles.older}
          />
        )}
        {!!olderError && <Text style={[styles.error, fileStyles.olderError]}>{olderError}</Text>}
        <View style={fileStyles.section}>
          <Text style={fileStyles.sectionTitle}>Shared files</Text>
          {files.length === 0 ? (
            <Text style={[styles.muted, fileStyles.empty]}>No files are attached to the loaded messages.</Text>
          ) : files.map((file) => {
            const busy = downloading.has(file.key);
            return (
              <View key={file.key} style={fileStyles.fileContainer}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Download and share ${file.name}`}
                  accessibilityState={{ disabled: busy, busy }}
                  disabled={busy}
                  onPress={() => void download(file)}
                  style={({ pressed }) => [fileStyles.fileRow, pressed && fileStyles.pressed, busy && styles.disabled]}
                >
                  <View style={fileStyles.badge}>
                    <Text style={fileStyles.badgeText}>{file.attachment.kind === "image" ? "IMG" : "FILE"}</Text>
                  </View>
                  <View style={fileStyles.fileText}>
                    <Text style={fileStyles.fileName} numberOfLines={1}>{file.name}</Text>
                    <Text style={styles.subtitle} numberOfLines={1}>{file.attachment.path}</Text>
                  </View>
                  {busy ? (
                    <ActivityIndicator color={colors.accent} size="small" />
                  ) : (
                    <Text style={fileStyles.download}>{shared.has(file.key) ? "↗" : "↓"}</Text>
                  )}
                </Pressable>
                {!!errors[file.key] && <Text style={[styles.error, fileStyles.fileError]}>{errors[file.key]}</Text>}
              </View>
            );
          })}
        </View>
        <View style={fileStyles.section}>
          <Text style={fileStyles.sectionTitle}>Recent changes</Text>
          <Text style={[styles.muted, fileStyles.hint]}>Paths reported by the bot. These entries are read-only.</Text>
          {changed.length === 0 ? (
            <Text style={[styles.muted, fileStyles.empty]}>No changed files in the loaded messages.</Text>
          ) : changed.map((path) => (
            <View key={path} style={fileStyles.changeRow}>
              <Text style={fileStyles.changeDot}>•</Text>
              <Text style={fileStyles.changePath}>{path}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const fileStyles = StyleSheet.create({
  back: { width: 42, height: 42, padding: 0 },
  content: { padding: 14, paddingBottom: 32, gap: 14 },
  older: { marginBottom: 2 },
  olderError: { marginTop: -8 },
  section: {
    padding: 14,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: "700" },
  hint: { marginTop: 5, fontSize: 12, lineHeight: 18 },
  empty: { marginTop: 12 },
  fileContainer: { marginTop: 10 },
  fileRow: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    padding: 10,
    borderRadius: 11,
    backgroundColor: colors.raised,
  },
  pressed: { opacity: 0.75 },
  badge: {
    width: 40,
    height: 40,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.background,
  },
  badgeText: { color: colors.accent, fontSize: 10, fontWeight: "700" },
  fileText: { flex: 1, minWidth: 0 },
  fileName: { color: colors.text, fontSize: 15, fontWeight: "600" },
  download: { color: colors.accent, fontSize: 24, paddingHorizontal: 4 },
  fileError: { marginTop: 6, fontSize: 12, lineHeight: 18 },
  changeRow: { flexDirection: "row", gap: 9, marginTop: 12, alignItems: "flex-start" },
  changeDot: { color: colors.accent, fontSize: 16, lineHeight: 20 },
  changePath: { flex: 1, color: colors.text, fontFamily: "monospace", fontSize: 12, lineHeight: 20 },
});
