import { fitsOnOneLine } from "../bot-profile.ts";
import { maxConcurrentBotThreads, type AppConfig } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import type { CoordinateBotsCall } from "../coordinator.ts";
import type { readBody } from "../harness/http.ts";
import { withPerson, type ActingPeople } from "../host/acting-person.ts";
import type { TeamConnectionsHost } from "../host/team-connections-host.ts";
import { peerApprovalFailure, requestPeerApproval, type ApprovalBus } from "../peer-approval.ts";
import type { WorkOrigin } from "../peer-provenance.ts";
import { redactSecretsInText } from "../redact.ts";
import { decideRoomPost, emptyRoomPostBudget, type RoomPostAttempt, type RoomPostBudget } from "../room-post-budget.ts";
import { serverLine } from "../server-lines.ts";
import type { BotRecord, GroupRecord, Message, Store } from "../store.ts";
import { personAsks as personAskAt } from "../thread-presence.ts";
import type { ThreadStarters } from "../thread-starters.ts";
import { PASS, type RouteHandler } from "./table.ts";

const MAX_ROOM_POSTS_PER_TURN = 3;
const ROOM_POST_MAX_CHARS = 4_000;

export interface InternalRoomPostDeps<C> {
  cfg: AppConfig;
  /** Cloud team when set; null elsewhere. */
  cloudTeam: unknown;
  store: Pick<Store, "bot" | "group" | "appendMessage" | "patchGroup" | "taskByThread" | "createTask">;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  roomPostEligibility(bot: BotRecord, group: GroupRecord, fromThreadId: string): { ok: true } | { ok: false; status: number; error: string };
  lastHumanRoomMessageAt(group: GroupRecord): number | undefined;
  peerReviewRequired(bot: BotRecord, threadId: string): boolean;
  approvalBus: ApprovalBus;
  isUnattended(botId?: string | null, threadId?: string): boolean;
  turnAttachmentKey(threadId: string, turnId?: string): string;
  liveTurnByThread: Pick<Map<string, string>, "get">;
  turnAttachmentsByTurn: Pick<Map<string, NonNullable<Message["attachments"]>>, "get" | "set">;
  threadLanguage(threadId: string): string | undefined;
  parentThreadModel(botId: string, parentThreadId: string): { modelSelection?: ModelSelection; approvalMode?: "ask" };
  threadStarters: Pick<ThreadStarters, "set">;
  teamConnections: Pick<TeamConnectionsHost, "handOnFor">;
  openerFrom(fromThreadId: string): string | undefined;
  startOrQueueOpenedThread(botId: string, threadId: string, text: string, unattended: boolean, origin: WorkOrigin):
    Promise<{ state: "running" } | { state: "queued"; position: number } | { state: "failed"; error: string }>;
  turnOrigin(capability: C): WorkOrigin;
  actingPeople: Pick<ActingPeople, "requester">;
  maxThreadsOpenedPerTurn: number;
}

export interface InternalRoomPostCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
  coordinateBots(call: CoordinateBotsCall): Promise<{ status: number; body: Record<string, unknown> }>;
}

/** post_to_room, and start_thread: a new thread of the bot's own, or one handed to a teammate. */
export function createInternalRoomPostRoutes<C extends { threadId: string; generation: string; depth: number; openedThreads: number; roomPosts?: number }>(
  deps: InternalRoomPostDeps<C>,
) {
  const {
    cfg, cloudTeam: CLOUD_TEAM, store, connectorThread, roomPostEligibility, lastHumanRoomMessageAt, peerReviewRequired, approvalBus, isUnattended,
    turnAttachmentKey, liveTurnByThread, turnAttachmentsByTurn, threadLanguage, parentThreadModel, threadStarters, teamConnections, openerFrom,
    startOrQueueOpenedThread, turnOrigin, actingPeople, maxThreadsOpenedPerTurn: MAX_THREADS_OPENED_PER_TURN,
  } = deps;
  const roomPostBudgets = new Map<string, RoomPostBudget>();
  return ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability, coordinateBots }: InternalRoomPostCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      // post_to_room appends role "bot", never "user" (which would start a round of real turns), starts no turn, and takes membership from the record.
      if (method === "POST" && path === "/api/internal/post-to-room") {
        const body = await readInternalBody();
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        const owner = connectorThread(from.id, fromThreadId);
        if (!owner) return json(res, 403, { error: "source conversation does not belong to sender" });
        const groupId = String(body.groupId ?? "").trim();
        const message = String(body.message ?? "").trim();
        const attachVoiceNote = body.attachVoiceNote === true;
        if (body.attachVoiceNote !== undefined && typeof body.attachVoiceNote !== "boolean") {
          return json(res, 400, { error: "attachVoiceNote must be true or false" });
        }
        if (!groupId || !message) {
          return json(res, 400, { error: "post_to_room needs group_id (from list_rooms) and message" });
        }
        if ((internalCapability.roomPosts ?? 0) >= MAX_ROOM_POSTS_PER_TURN) {
          return json(res, 429, { error: `You have already posted ${MAX_ROOM_POSTS_PER_TURN} times this turn, which is the limit. Do not retry — finish your turn and say anything further to the user directly.` });
        }
        if (message.length > ROOM_POST_MAX_CHARS) {
          return json(res, 400, {
            error: `a room post is at most ${ROOM_POST_MAX_CHARS} characters — post the short version and keep the detail in your own reply`,
          });
        }
        let room = store.group(groupId);
        if (!room) return json(res, 404, { error: "no such room — call list_rooms and copy the exact id from the result" });
        if (room.id === owner.group?.id) {
          return json(res, 409, { error: "you are already speaking in that room — say it in your reply instead" });
        }
        const eligibility = roomPostEligibility(from, room, fromThreadId);
        if (!eligibility.ok) return json(res, eligibility.status, { error: eligibility.error });
        // The budget is read BEFORE any approval card and CHARGED only on the path that actually appends.
        const askBudget = (bot: BotRecord, group: GroupRecord) => {
          const attempt: RoomPostAttempt = {
            botId: bot.id,
            botName: bot.name,
            text: message,
            now: Date.now(),
          };
          const askedAt = owner.group ? undefined : personAskAt.get(fromThreadId);
          const spokeAt = Math.max(lastHumanRoomMessageAt(group) ?? -Infinity, askedAt ?? -Infinity);
          if (Number.isFinite(spokeAt)) attempt.lastHumanAt = spokeAt;
          return decideRoomPost(roomPostBudgets.get(group.id) ?? emptyRoomPostBudget(), attempt);
        };
        // A refusal is stored, an allowance is not: losing a refusal would let a ring re-form one call later.
        const preflight = askBudget(from, room);
        if (!preflight.allowed) {
          roomPostBudgets.set(room.id, preflight.budget);
          return json(res, 429, { error: preflight.message });
        }
        let poster = from;
        if (peerReviewRequired(from, fromThreadId)) {
          // A bot the user asked to be consulted about is consulted here too, or this would be the one way round it.
          const verdict = await requestPeerApproval(
            approvalBus,
            from,
            { id: room.id, name: room.name },
            message,
            "post_to_room",
            fromThreadId,
          );
          requireActiveInternalCapability();
          if (verdict !== "allow") return json(res, 200, peerApprovalFailure(verdict));
          // Re-read both records, so nothing is posted through on a stale decision.
          const freshFrom = store.bot(internalSender.id);
          const freshRoom = store.group(groupId);
          if (!freshFrom || !freshRoom) return json(res, 404, { error: "that bot or room no longer exists" });
          const stillEligible = roomPostEligibility(freshFrom, freshRoom, fromThreadId);
          if (!stillEligible.ok) return json(res, stillEligible.status, { error: stillEligible.error });
          poster = freshFrom;
          room = freshRoom;
        }
        const decision = askBudget(poster, room);
        roomPostBudgets.set(room.id, decision.budget);
        if (!decision.allowed) return json(res, 429, { error: decision.message });
        // Reading the mark keeps its window alive through a turn that only posts; an aged-out mark would hand the next hop to auto-approve.
        const unattended = isUnattended(poster.id, internalCapability.threadId);
        let attachedVoiceNote = false;
        let stagedAttachments: NonNullable<Message["attachments"]> = [];
        let detachParkedAudio: (() => void) | undefined;
        if (attachVoiceNote) {
          const parkedKey = turnAttachmentKey(fromThreadId, liveTurnByThread.get(fromThreadId));
          const parked = turnAttachmentsByTurn.get(parkedKey) ?? [];
          const audio = parked.filter((attachment) => attachment.kind === "audio");
          if (!audio.length) {
            return json(res, 400, { error: "no voice note to attach — call send_voice_note in this turn first" });
          }
          stagedAttachments = audio.map((attachment) => ({
            kind: "audio" as const,
            path: attachment.path,
            mime: attachment.mime,
            ...(attachment.text?.trim() ? { text: redactSecretsInText(attachment.text.trim()) } : {}),
          }));
          attachedVoiceNote = true;
          // Unpark only after the append lands: a persistence failure must leave the clip parked.
          detachParkedAudio = () =>
            turnAttachmentsByTurn.set(
              parkedKey,
              parked.filter((attachment) => attachment.kind !== "audio"),
            );
        }
        const posted = store.appendMessage(room.threadId, {
          role: "bot",
          kind: "text",
          text: message,
          from: { botId: poster.id, name: poster.name, color: poster.color },
          peerPost: unattended ? { unattended: true } : {},
          ...(attachedVoiceNote ? { attachments: stagedAttachments } : {}),
        });
        internalCapability.roomPosts = (internalCapability.roomPosts ?? 0) + 1;
        detachParkedAudio?.();
        store.patchGroup(room.id, { unread: true });
        const chip: Omit<Message, "id" | "at"> = {
          role: "bot",
          kind: "activity",
          tool: { name: serverLine(threadLanguage(fromThreadId), "server.rooms.postedIn", { room: room.name }), ok: true },
          comm: { groupId: room.id, withBotId: poster.id, withName: room.name, withColor: poster.color },
        };
        if (owner.group) chip.from = { botId: poster.id, name: poster.name, color: poster.color };
        store.appendMessage(fromThreadId, chip);
        return json(res, 201, { ok: true, messageId: posted.id, roomName: room.name, attachedVoiceNote });
      }
      // start_thread never activates: a bot must not move what the person is looking at.
      if (method === "POST" && path === "/api/internal/threads") {
        const body = await readInternalBody();
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        const owner = connectorThread(from.id, fromThreadId);
        if (!owner) return json(res, 403, { error: "source conversation does not belong to sender" });
        if (
          body.depth !== undefined &&
          (!Number.isInteger(body.depth) || body.depth < 0 || body.depth !== internalCapability.depth)
        ) {
          return json(res, 403, { error: "the recursion depth does not match this turn" });
        }
        const title = String(body.title ?? "").trim();
        const message = String(body.message ?? "").trim();
        if (!title || !message) return json(res, 400, { error: "title and message are required" });
        if (title.length > 80) return json(res, 400, { error: "title must be at most 80 characters" });
        if (!fitsOnOneLine(title)) return json(res, 400, { error: "title must fit on one line" });
        if (internalCapability.openedThreads >= MAX_THREADS_OPENED_PER_TURN) {
          return json(res, 429, { error: `You have already opened ${MAX_THREADS_OPENED_PER_TURN} threads this turn, which is the limit. Do not retry — finish your turn and tell the person which threads you still wanted to open, so they can open them or ask you again.` });
        }
        const toBotId = typeof body.toBotId === "string" && body.toBotId.trim() ? body.toBotId.trim() : from.id;
        const target = store.bot(toBotId);
        if (!target) return json(res, 404, { error: "no such bot" });
        const folder = typeof body.folder === "string" ? body.folder.trim() : "";
        let projectId: string | undefined;
        if (folder) {
          const project = (target.projects ?? []).find(
            (candidate) => candidate.id === folder || candidate.name.trim().toLowerCase() === folder.toLowerCase(),
          );
          if (!project) {
            const names = (target.projects ?? []).map((candidate) => candidate.name).join(", ");
            return json(res, 400, { error: `@${target.name} has no folder named "${folder}"${names ? ` — the folders are: ${names}` : " — it has no folders; leave folder out"}` });
          }
          projectId = project.id;
        }
        const sourceTitle = owner.group ? owner.group.name : (store.taskByThread(from.id, fromThreadId)?.title ?? "");
        if (target.id === from.id) {
          const inherited = parentThreadModel(from.id, fromThreadId);
          const task = store.createTask(from.id, title, false, projectId, { botId: from.id, name: from.name, at: Date.now() },
            inherited.approvalMode, inherited.modelSelection);
          if (!task) return json(res, 500, { error: "couldn't create that thread" });
          threadStarters.set(task.threadId, (CLOUD_TEAM ? teamConnections.handOnFor(internalCapability.threadId, internalCapability.generation) : null) ?? openerFrom(fromThreadId));
          internalCapability.openedThreads += 1;
          const chip: Omit<Message, "id" | "at"> = {
            role: "bot",
            kind: "activity",
            tool: { name: serverLine(threadLanguage(fromThreadId), "server.rooms.openedThread", { title: task.title }), ok: true },
            threadRef: { botId: from.id, threadId: task.threadId, title: task.title },
          };
          if (owner.group) chip.from = { botId: from.id, name: from.name, color: from.color };
          store.appendMessage(fromThreadId, chip);
          // Mark the bot's own words, so a later turn never mistakes the request for the person's.
          const opening = `[Thread you opened yourself${sourceTitle ? ` from #${sourceTitle}` : ""}. The request below is your own words, not the person's: do the work here and end with a clear result they can read.]\n\n${message}`;
          const outcome = await startOrQueueOpenedThread(from.id, task.threadId, opening, isUnattended(from.id, fromThreadId), withPerson(turnOrigin(internalCapability), actingPeople.requester(internalCapability.threadId, internalCapability.generation)));
          return json(res, 201, {
            threadId: task.threadId,
            title: task.title,
            botId: from.id,
            botName: from.name,
            self: true,
            limit: maxConcurrentBotThreads(cfg),
            ...outcome,
          });
        }
        const result = await coordinateBots({ botIds: [target.id], message, rework: false, thread: "new", reply: "resume", consult: false, title, projectId });
        return json(res, result.status, result.body);
      }
      return PASS;
    };
}
