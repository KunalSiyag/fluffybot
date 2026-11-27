import { File as ExpoFile, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { downloadMessageFile } from "./api";
import { errorText } from "./store";
import type { Session } from "./types";

export interface MessageFile {
  threadId: string;
  messageId: string;
  path: string;
  name: string;
  mime?: string;
}

export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function localFileName(file: MessageFile): string {
  const name = Array.from(file.name, (char) => (char === "/" || char === "\\" || char < " " ? "_" : char))
    .join("")
    .replace(/^\.+$/, "");
  return `${file.messageId.replace(/[^\w-]/g, "_")}-${name || "attachment"}`;
}

/** Downloads with the session's bearer token, since a file link opened in Safari has no way to send it. */
export async function shareMessageFile(session: Session, file: MessageFile): Promise<void> {
  const result = await downloadMessageFile(session, file.threadId, file.messageId, file.path);
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing is not available on this device.");
  const destination = new ExpoFile(Paths.cache, "downloads", localFileName(file));
  destination.create({ intermediates: true, overwrite: true });
  await destination.write(result.bytes);
  await Sharing.shareAsync(destination.uri, {
    mimeType: result.mimeType ?? file.mime,
    dialogTitle: `Share ${file.name}`,
  });
}

export function useFileOpener(session: Session) {
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState("");
  const open = async (file: MessageFile) => {
    if (opening) return;
    setOpening(file.path);
    setError("");
    try {
      await shareMessageFile(session, file);
    } catch (cause) {
      setError(`Couldn't open ${file.name}: ${errorText(cause)}`);
    } finally {
      setOpening(null);
    }
  };
  return { open, opening, error };
}

/** The path a Markdown link names when it points at a file on the FluffyBot rather than a web page. */
export function localFilePath(href: string): string | null {
  if (/^file:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.username || url.password || url.port || url.search || url.hash) return null;
      if (url.hostname && url.hostname !== "localhost") return null;
      const path = decodeURIComponent(url.pathname);
      return path.startsWith("/") ? path : null;
    } catch {
      return null;
    }
  }
  if (href.startsWith("//") || href.startsWith("#")) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return null;
  return href || null;
}
