import { ATTACHMENTS_DIR, deleteAttachment, saveAudio } from "../attachments.ts";
import { attachForTurn, saveBotAttachment, type BotAttachment, type SavedBotAttachment } from "../bot-attachment.ts";
import type { AppConfig } from "../config.ts";
import { VM_WORKSPACE_GUEST, type LocalVmTarget } from "../container-computer.ts";
import type { readBody } from "../harness/http.ts";
import type { CloudTeamHost } from "../host/cloud-team-host.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import * as tts from "../tts/index.ts";
import { PASS, type RouteHandler } from "./table.ts";

const MAX_ATTACHED_FILES_PER_TURN = 10;

type AttachmentCapability = { threadId: string; boxId?: string | null; deliversSavedFiles?: boolean; turnStartedAt?: number; attachedFiles?: number };

export interface InternalAttachmentDeps<C extends AttachmentCapability> {
  cfg: AppConfig;
  dataDir: string;
  store: Pick<Store, "appendMessage">;
  teamHost: Pick<CloudTeamHost, "browserAudience">;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  attachmentVmForTurn(capability: C): Promise<LocalVmTarget | undefined>;
  browserDownloadsFolder(botId: string, profile: string | undefined, audience: ReturnType<CloudTeamHost["browserAudience"]>): string | null;
  messageFileRootsForThread(senderId: string, threadId: string): string[];
  claimedBoatId(capability: C): string | undefined;
  attachmentFromComputer(boxId: string, path: string, name: string | undefined, notThere: unknown): Promise<SavedBotAttachment>;
  internalCapabilityIsActive(capability: C): boolean;
  botForThread(botId: string, threadId: string): BotRecord | null;
  liveTurnByThread: Pick<Map<string, string>, "get">;
  turnAttachmentKey(threadId: string, turnId?: string): string;
  turnAttachmentsByTurn: Pick<Map<string, BotAttachment[]>, "get" | "set">;
}

export interface InternalAttachmentCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
}

/** attach_file posts a file from the bot's own folders into its conversation; a voice note parks a spoken clip on the turn. */
export function createInternalAttachmentRoutes<C extends AttachmentCapability>(deps: InternalAttachmentDeps<C>) {
  const {
    cfg, dataDir: DATA_DIR, store, teamHost, connectorThread, attachmentVmForTurn, browserDownloadsFolder, messageFileRootsForThread, claimedBoatId,
    attachmentFromComputer, internalCapabilityIsActive, botForThread, liveTurnByThread, turnAttachmentKey, turnAttachmentsByTurn,
  } = deps;
  const attachFile = ({ internalCapability, internalSender, readInternalBody }: Omit<InternalAttachmentCaller<C>, "requireActiveInternalCapability">): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/attach-file") {
        const from = internalSender;
        const threadId = internalCapability.threadId;
        const source = connectorThread(from.id, threadId);
        if (!source) return json(res, 403, { error: "source conversation does not belong to sender" });
        const body = await readInternalBody();
        const requestedPath = typeof body.path === "string" ? body.path : "";
        const requestedName = typeof body.name === "string" ? body.name : undefined;
        try {
          const vm = await attachmentVmForTurn(internalCapability);
          // What the bot's own built-in browser downloaded: never another bot's, whose folder is named for its own profile.
          const downloads = browserDownloadsFolder(from.id, from.browserProfile, teamHost.browserAudience(threadId));
          const outcome = await attachForTurn(internalCapability, MAX_ATTACHED_FILES_PER_TURN, {
            save: async () => {
              try {
                return await saveBotAttachment({
                  path: requestedPath,
                  name: requestedName,
                  // The attachment store is not a source: only the bot's own files are.
                  roots: [...messageFileRootsForThread(from.id, threadId).filter((root) => root !== ATTACHMENTS_DIR), ...(downloads ? [downloads] : [])],
                  ...(vm ? { guest: { root: VM_WORKSPACE_GUEST, host: vm.workspaceDir } } : {}),
                  // Saved outside those folders this turn, never from the data dir, which holds every bot's memory and the app's state.
                  ...(internalCapability.deliversSavedFiles && internalCapability.turnStartedAt !== undefined
                    ? { savedThisTurn: { since: internalCapability.turnStartedAt, refuse: [DATA_DIR] } }
                    : {}),
                });
              } catch (error) {
                const boxId = internalCapability.boxId === undefined ? null : internalCapability.boxId ?? claimedBoatId(internalCapability);
                const missing = (error as { status?: unknown }).status === 404 || (error as { code?: unknown }).code === "outside_workspace";
                if (!boxId || !missing || !requestedPath.startsWith("/")) throw error;
                return await attachmentFromComputer(boxId, requestedPath, requestedName, error);
              }
            },
            stillLive: () => internalCapabilityIsActive({ ...internalCapability, ...(vm ? { localVmTarget: vm } : {}) }) &&
              connectorThread(from.id, threadId) !== null,
            publish: (saved) => {
              store.appendMessage(threadId, {
                role: "bot",
                kind: "text",
                text: "",
                attachments: [saved.attachment],
                ...(source.group ? { from: { botId: from.id, name: from.name, color: from.color } } : {}),
              });
            },
            discard: (saved) => deleteAttachment(saved.attachment.path),
          });
          if (outcome.status === "limit") {
            return json(res, 429, { error: `You already attached ${MAX_ATTACHED_FILES_PER_TURN} files this turn. Put the rest in one document or archive summary instead.` });
          }
          if (outcome.status === "ended") {
            return json(res, 409, { error: "This turn ended before the file could be attached, so nothing was posted." });
          }
          const { saved } = outcome;
          const label = saved.attachment.kind === "file"
            ? saved.attachment.name
            : (requestedName?.trim() || requestedPath.split(/[\\/]/).at(-1) || "image");
          return json(res, 200, { ok: true, name: label, bytes: saved.bytes });
        } catch (error) {
          const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
          const message = status === 404
            ? `No file was found at ${requestedPath}. Save it under /home/cua/workspace (or your working folder) and pass its exact path.`
            : error instanceof Error ? error.message : "could not attach that file";
          return json(res, status, { error: message });
        }
      }
      return PASS;
    };
  const voiceNote = ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability }: InternalAttachmentCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/voice-note") {
        const body = await readInternalBody();
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) return json(res, 400, { error: "text required" });
        if (text.length > 1000) return json(res, 413, { error: "voice notes are limited to 1000 characters" });
        // Advertisement is presentation only: re-check the capability here.
        const voiceBot = botForThread(internalSender.id, internalCapability.threadId) ?? internalSender;
        if (voiceBot.voiceNotes === false) {
          return json(res, 403, { error: "voice notes are turned off for this bot" });
        }
        try {
          const audio = await tts.speak(cfg, text, voiceBot.voice);
          // Synthesis can outlive its turn: re-check before saving, so the clip never parks onto a later turn.
          requireActiveInternalCapability();
          const turnId = liveTurnByThread.get(internalCapability.threadId);
          if (!turnId) {
            return json(res, 409, { error: "this turn has not started yet or already ended" });
          }
          const saved = saveAudio(Buffer.from(audio.bytes), audio.mime);
          const key = turnAttachmentKey(internalCapability.threadId, turnId);
          const current = turnAttachmentsByTurn.get(key) ?? [];
          current.push({ kind: "audio", path: saved.path, mime: saved.mime, text });
          turnAttachmentsByTurn.set(key, current);
          return json(res, 201, { attached: true });
        } catch (error) {
          if (error instanceof tts.NoVoiceConfigured) return json(res, 409, { error: error.message });
          const status = (error as { status?: number }).status;
          if (typeof status === "number" && status >= 400 && status < 500) {
            return json(res, status, { error: error instanceof Error ? error.message : "voice note failed" });
          }
          throw error;
        }
      }
      return PASS;
    };
  return { attachFile, voiceNote };
}
