import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fitsOnOneLine } from "../bot-profile.ts";
import { inMyFolderCwd } from "../bot-cwd.ts";
import type { Coordinator, CoordinateBotsCall, HandoffOpener, HandoffOptions, HandoffView } from "../coordinator.ts";
import type { readBody } from "../harness/http.ts";
import type { ActingPeople } from "../host/acting-person.ts";
import type { createDelegatedLevel } from "../host/delegated-level.ts";
import { outsideRoomNote, sentRow } from "../host/handoff-sent.ts";
import type { createQuestionRouting } from "../host/question-routing.ts";
import type { createRoomAccess } from "../host/room-access.ts";
import type { createRoomJobs } from "../host/room-jobs.ts";
import type { TeamConnectionsHost } from "../host/team-connections-host.ts";
import type { createTeammatePrompts } from "../host/teammate-prompts.ts";
import { workThreadFor } from "../host/work-thread.ts";
import { peerApprovalFailure, requestPeerApproval, type ApprovalBus } from "../peer-approval.ts";
import { peerDeliveryReceipt, type PeerDeliveryReceipt } from "../peer-delivery.ts";
import { canManage, canReach, resolveTeammate } from "../peer-roster.ts";
import { redactSecretsInText } from "../redact.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import type { ThreadStarters } from "../thread-starters.ts";
import type { createTraceRecorder } from "../usage-trace/recorder.ts";
import { PASS, type RouteHandler } from "./table.ts";

type RoomAccess = ReturnType<typeof createRoomAccess>;

export interface InternalCoordinationDeps<C> {
  dataDir: string;
  /** Cloud team when set; null elsewhere. */
  cloudTeam: unknown;
  maxThreadsOpenedPerTurn: number;
  store: Pick<Store, "bot" | "bots" | "group" | "groupByThread" | "taskByThread" | "projectBotForTask" | "createTask" | "deleteTask" | "appendMessage">
    & Parameters<typeof workThreadFor>[0];
  coordinator: Pick<Coordinator, "beginTurn" | "answersTo" | "node" | "enqueue" | "endTurn" | "status" | "outstandingFor" | "poll">;
  roomHandoffProblem: RoomAccess["roomHandoffProblem"];
  roomHandoffTarget: RoomAccess["roomHandoffTarget"];
  placesElsewhere: { explain: NonNullable<Parameters<typeof resolveTeammate>[3]> };
  peerReviewRequired(bot: BotRecord, threadId: string): boolean;
  approvalBus: ApprovalBus;
  teamConnections: Pick<TeamConnectionsHost, "handOnFor">;
  handoffOpener(capability: C, threadId: string): HandoffOpener | undefined;
  approvalModeForTurn(bot: BotRecord, peerInitiated?: boolean, threadId?: string): Parameters<Coordinator["beginTurn"]>[0]["level"];
  roomJobs: Pick<ReturnType<typeof createRoomJobs>, "useLanes" | "openLane" | "describeRoomJobs">;
  openerFrom(fromThreadId: string): string | undefined;
  teammatePrompts: Pick<ReturnType<typeof createTeammatePrompts>, "actsForPerson">;
  threadReadableFrom(threadId: string): (other: string) => boolean;
  questionRouting: Pick<ReturnType<typeof createQuestionRouting>, "answerForPerson" | "relay">;
  threadStarters: Pick<ThreadStarters, "get" | "set">;
  delegatedLevel: Pick<ReturnType<typeof createDelegatedLevel>, "apply">;
  usageTrace: Pick<ReturnType<typeof createTraceRecorder>, "link">;
  liveTurnByThread: Pick<Map<string, string>, "get">;
  actingPeople: Pick<ActingPeople, "handOn">;
  threadLanguage(threadId: string): string | undefined;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
}

export interface InternalCoordinationCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  requireActiveInternalCapability(): void;
  /** A bot running outside this server, on its standing token. */
  external: boolean;
}

export interface InternalCoordinationRouteCaller<C> extends InternalCoordinationCaller<C> {
  readInternalBody(): ReturnType<typeof readBody>;
  coordinateBots(call: CoordinateBotsCall): Promise<{ status: number; body: Record<string, unknown> }>;
}

/** coordinate_bots (asking, delegating to or notifying teammates) and assignment_status. */
export function createInternalCoordination<C extends {
  botId: string; threadId: string; generation: string; openedThreads: number; roomHandoffId?: string; delegatedThisTurn?: Set<string>;
}>(deps: InternalCoordinationDeps<C>) {
  const {
    dataDir: DATA_DIR, cloudTeam: CLOUD_TEAM, maxThreadsOpenedPerTurn: MAX_THREADS_OPENED_PER_TURN, store, coordinator, roomHandoffProblem, roomHandoffTarget,
    placesElsewhere, peerReviewRequired, approvalBus, teamConnections, handoffOpener, approvalModeForTurn, roomJobs, openerFrom, teammatePrompts,
    threadReadableFrom, questionRouting, threadStarters, delegatedLevel, usageTrace, liveTurnByThread, actingPeople, threadLanguage, connectorThread,
  } = deps;
  return {
    coordinateBots({ internalCapability, internalSender, requireActiveInternalCapability, external: EXTERNAL }: InternalCoordinationCaller<C>) {
      const delegatedThisTurn = (taskId: string) => {
        (internalCapability.delegatedThisTurn ??= new Set()).add(taskId);
      };
      const coordinateBots = async (call: CoordinateBotsCall): Promise<{ status: number; body: Record<string, unknown> }> => {
        const refuse = (status: number, error: string, more: Record<string, unknown> = {}) => ({ status, body: { error, ...more } });
        const source = store.groupByThread(internalCapability.threadId);
        if (source && (source.dm || !source.memberIds.includes(internalSender.id))) {
          return refuse(403, "Coordination needs a room you are a member of, or your own conversation.");
        }
        const address = { groupId: source?.id, threadId: internalCapability.threadId, botId: internalSender.id };
        const problem = roomHandoffProblem(address);
        if (problem) return refuse(403, problem);
        if (call.consult && call.reply === "none") return refuse(400, "consult asks a question whose answer comes back to you; leave reply out");
        const groupId = call.groupId ?? source?.id;
        const destination = groupId ? store.group(groupId) : undefined;
        if (groupId && !destination) return refuse(404, "No such room; use list_room_targets.");
        const botIds: string[] = [];
        for (const raw of call.botIds) {
          const resolved = resolveTeammate(store.bots, internalSender, raw, placesElsewhere.explain);
          if ("error" in resolved) return refuse(403, resolved.error);
          botIds.push(resolved.id);
        }
        if (new Set(botIds).size !== botIds.length) return refuse(400, "bot_ids name the same teammate twice — send each teammate once");
        const addressedRoom = destination && { id: destination.id, name: destination.name, here: destination.id === source?.id };
        const roomThreadId = destination && (addressedRoom?.here ? address.threadId : destination.threadId);
        const targets = botIds.map(botId => roomHandoffTarget({ groupId: destination?.id, threadId: roomThreadId ?? store.bot(botId)?.threadId ?? "", botId }, address));
        const direct = targets.some(target => !target.groupId), fresh = direct && call.thread === "new";
        const folder = inMyFolderCwd(call.inMyFolder, direct, store.taskByThread(internalSender.id, address.threadId)?.cwd, DATA_DIR);
        if (folder.error) return refuse(400, folder.error);
        if (fresh && !EXTERNAL && internalCapability.openedThreads >= MAX_THREADS_OPENED_PER_TURN) {
          return refuse(429, `You have already opened ${MAX_THREADS_OPENED_PER_TURN} threads this turn, which is the limit. Do not retry — finish your turn and tell the person which threads you still wanted to open, so they can open them or ask you again.`);
        }
        for (const target of targets) {
            // Echo only the id the caller sent, never a bot's name.
          const addressed = store.bot(target.botId);
          const eligibility =
            target.botId === internalSender.id ? "Choose a teammate, not yourself"
            : !addressed ? `No bot with id "${target.botId}" — call list_bots and copy the exact id from the result`
            : addressed.hidden ? `The bot with id "${target.botId}" is no longer available — call list_bots for the ones you can reach`
            : roomHandoffProblem(target, address);
          if (eligibility) return refuse(403, eligibility);
        }
        let approvalGranted = false;
        if (peerReviewRequired(internalSender, address.threadId)) {
          const verdicts = await Promise.all(targets.map(target =>
            requestPeerApproval(approvalBus, internalSender, store.bot(target.botId)!, call.message, call.consult ? "ask_bot" : "delegate_bot", address.threadId)));
          requireActiveInternalCapability();
          const blocked = verdicts.flatMap((verdict, index) => verdict === "allow" ? []
            : [{ botId: targets[index]!.botId, ...peerApprovalFailure(verdict) }]);
          if (blocked.length) return refuse(403,
            blocked.every(failure => failure.approvalOutcome === "deny")
              ? "Denied by user; no work sent."
              : `${blocked.map(failure => failure.error).join("; ")}; no work sent.`,
            { approvals: blocked });
          approvalGranted = true;
        }
        const requestBatchKey = destination ? randomUUID() : undefined, handOnFor = CLOUD_TEAM ? teamConnections.handOnFor(internalCapability.threadId, internalCapability.generation) : null;
        const generation = EXTERNAL ? randomUUID() : internalCapability.generation;
        if (EXTERNAL) {
          const opener = handoffOpener(internalCapability, address.threadId);
          const running = store.projectBotForTask(internalSender.id, address.threadId) ?? internalSender;
          coordinator.beginTurn({ id: generation, address, brief: call.message, level: approvalModeForTurn(running, true, address.threadId), ...(opener ? { opener } : {}) });
        }
        const mode: NonNullable<HandoffOptions["mode"]> = call.consult ? "consult" : call.reply === "none" ? "notify" : "work";
        const reply: NonNullable<HandoffOptions["reply"]> = call.reply === "none" ? "none" : EXTERNAL ? "poll" : "resume";
        const returns = reply === "none" ? "nothing comes back from it" : reply === "poll" ? "read its result with assignment_status" : "its result will resume you";
        const inRoom = targets.filter(target => target.groupId).length, lanes = inRoom > 0 && roomJobs.useLanes(destination!, roomThreadId!, inRoom, mode);
        const receipts: PeerDeliveryReceipt[] = [];
        const refused: string[] = [];
        for (const target of targets) {
          let createdThread: string | undefined;
          const room = target.groupId ? destination : undefined;
          try {
            requireActiveInternalCapability();
            const recipient = store.bot(target.botId);
            if (!recipient) throw new Error("The recipient no longer exists");
            // Work a person's request hands on opens in the receiving bot's chat with them when it may use their own apps.
            const opener = (room ? null : handOnFor) ?? openerFrom(address.threadId);
            // A Chief answers, for the person, the question a teammate it manages waits on in a thread the Chief did not open.
            const forPerson = EXTERNAL || room || fresh || call.answers || mode !== "work" || call.thread === "standing" || !teammatePrompts.actsForPerson(internalSender, internalCapability.threadId) || !canManage(internalSender, recipient) || !threadReadableFrom(internalCapability.threadId)(call.thread) ? undefined : await questionRouting.answerForPerson({ sender: internalSender, senderThreadId: address.threadId, target: recipient, threadId: call.thread, message: call.message });
            if (forPerson) { if (forPerson.outcome === "failed") refused.push(forPerson.detail); receipts.push(forPerson); continue; }
            const continued = room || fresh ? undefined : workThreadFor(store, { botId: target.botId, botName: recipient.name, fromBotId: internalSender.id, fromThreadId: address.threadId, thread: call.thread, notice: mode === "notify",
              answering: coordinator.answersTo(internalCapability.roomHandoffId ?? generation), also: (task) => !CLOUD_TEAM || threadStarters.get(task.threadId) === opener });
            const relayed = EXTERNAL || (!call.answers && (room || fresh || mode === "consult")) ? undefined : await questionRouting.relay({ sender: internalSender, senderThreadId: address.threadId,
              senderNode: coordinator.node(internalCapability.roomHandoffId ?? generation), target: recipient, message: call.message, ...(call.answers ? { answers: call.answers } : {}), ...(continued ? { threadId: continued.threadId } : {}),
              ...(internalCapability.delegatedThisTurn ? { sentThisTurn: internalCapability.delegatedThisTurn } : {}) });
            if (relayed) { if (relayed.outcome === "failed") refused.push(relayed.detail); receipts.push(relayed); continue; }
            const lane = room && lanes ? roomJobs.openLane(room, target.threadId, target.botId, internalSender, call.message) : undefined;
            const via = lane ? "lane" : room ? "room" : "direct";
            if (lane?.created) createdThread = lane.threadId;
            if (lane) delegatedLevel.apply(internalSender, internalCapability.threadId, internalCapability.roomHandoffId ?? generation, recipient, lane.threadId);
            if (!room) {
              const opened = { botId: internalSender.id, name: internalSender.name, threadId: address.threadId, at: Date.now() };
              const task = continued ?? (fresh
                ? store.createTask(target.botId, call.title ?? (call.message.replace(/\s+/g, " ").trim().slice(0, 60) || `From ${internalSender.name}`), false, call.projectId, opened, undefined, undefined, folder.cwd)
                : store.createTask(target.botId, `@${internalSender.name} · work`, false, undefined, { ...opened, kind: "work" }, undefined, undefined, folder.cwd));
              if (!task) throw new Error("The recipient no longer exists");
              target.threadId = task.threadId;
              if (!continued) createdThread = task.threadId;
              delegatedLevel.apply(internalSender, internalCapability.threadId, internalCapability.roomHandoffId ?? generation, recipient, target.threadId);
            }
            const routed = lane ? { botId: target.botId, threadId: lane.threadId } : target;
            const { node, duplicate } = coordinator.enqueue(address, generation, internalCapability.roomHandoffId, routed, call.message, {
              mode, reply, thread: lane || fresh ? "new" : "standing", approvalGranted, rework: call.rework, ...(lane ? {} : { requestBatchKey }),
              ...(call.doneWhen ? { doneWhen: call.doneWhen } : {}),
            });
            usageTrace.link(node.id, node.parentId, { threadId: internalCapability.threadId, turnId: liveTurnByThread.get(internalCapability.threadId) ?? "" }); if (!duplicate) actingPeople.handOn(internalCapability, node);
            if (duplicate && createdThread) store.deleteTask(target.botId, createdThread);
            else if (createdThread) {
              threadStarters.set(createdThread, opener);
              if (fresh && !EXTERNAL) internalCapability.openedThreads += 1;
            }
            createdThread = undefined;
            const title = via === "room" ? undefined : store.taskByThread(node.botId, node.threadId)?.title;
            const finished: Partial<Record<HandoffView["status"], string>> = {
              completed: "it already finished and its result stands; send it with rework=true to run it again",
              failed: "it failed; send it with rework=true to retry", cancelled: "it was cancelled; send it with rework=true to retry",
            };
            const notSent = duplicate && finished[node.status] ? `not sent again: ${finished[node.status]}` : undefined;
            if (notSent) refused.push(notSent);
            receipts.push(peerDeliveryReceipt({
              botId: node.botId,
              botName: recipient.name,
              outcome: notSent ? "failed" : !duplicate || node.status === "queued" ? "queued" : "injected",
              detail: notSent ?? (duplicate
                ? `already sent: it is ${node.status === "queued" ? "queued" : "under way"} and ${returns}`
                : lane
                  ? `runs in its own thread "${lane.title}", in parallel with the other room jobs; its result posts in this room and ${returns}`
                  : title
                    ? `${outsideRoomNote(addressedRoom, via)}sent to "${title}"; it runs after anything still running there`
                    : "handed to the coordinator; the teammate's turn has not started yet"),
              requestId: node.id,
              ...(via === "room" ? {} : { threadId: node.threadId }),
            }));
            if (!duplicate) {
              if (!EXTERNAL) delegatedThisTurn(node.id);
              store.appendMessage(address.threadId, sentRow({ sender: internalSender, recipient, threadId: node.threadId, room: addressedRoom, via, language: threadLanguage(address.threadId),
                reason: call.reason, doneWhen: call.doneWhen ? redactSecretsInText(call.doneWhen) : undefined, title: store.taskByThread(recipient.id, node.threadId)?.title }));
            }
          } catch (error) {
            if (createdThread) store.deleteTask(target.botId, createdThread);
            const said = error instanceof Error ? error.message : String(error);
            refused.push(said);
              // A bot hidden since the call was admitted is not the sender's to see: keep the id, no current name.
            const current = store.bot(target.botId);
            receipts.push(peerDeliveryReceipt({ botId: target.botId, ...(current && !current.hidden ? { botName: current.name } : {}), outcome: "failed", detail: said }));
          }
        }
        const sent = refused.length < receipts.length;
        const lead = destination && sent ? roomJobs.describeRoomJobs(destination, roomThreadId!, receipts,
          { senderId: internalSender.id, returns, lanes, awaited: reply !== "none" }) : "";
        if (EXTERNAL) coordinator.endTurn(generation, { ok: sent, text: sent ? "" : refused.join("; ") });
        const message = reply === "none"
          ? "Sent one way. Nothing comes back and nothing resumes you; continue your turn."
          : reply === "poll"
            ? "Handed to the coordinator. Read each result with assignment_status (id: a receipt's requestId, or rootId for the whole call), long-polling with wait_ms."
            : "End your turn after sending all work. These actual teammates will reply and resume you automatically. Do not poll or wait.";
        return { status: sent ? 200 : 409, body: { receipts, ...(sent ? { message: lead ? `${lead} ${message}` : message } : { error: refused.join("; ") }),
          ...(EXTERNAL && sent ? { rootId: generation } : {}) } };
      };
      return coordinateBots;
    },
    routes: ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability, external: EXTERNAL, coordinateBots }: InternalCoordinationRouteCaller<C>): RouteHandler => async ({ res, url, path, method, json }) => {
      if (method === "GET" && path === "/api/internal/assignment-status") {
        const id = url.searchParams.get("id")?.trim() ?? "";
        const fromThreadId = internalCapability.threadId;
        if (!connectorThread(internalSender.id, fromThreadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
        type Row = NonNullable<ReturnType<Coordinator["status"]>>["assignment"];
        const shape = (a: Row) => ({
          id: a.id, botId: a.assignee.botId, botName: store.bot(a.assignee.botId)?.name ?? a.assignee.botId, status: a.status,
          ...(a.outcome !== undefined ? { outcome: a.outcome } : {}), ...(a.outcomeDetail !== undefined ? { outcomeDetail: a.outcomeDetail } : {}),
          result: a.result, ...(a.question !== undefined ? { question: a.question } : {}), mode: a.mode, reply: a.reply,
          createdAt: a.createdAt, ...(a.startedAt !== undefined ? { startedAt: a.startedAt } : {}), ...(a.finishedAt !== undefined ? { finishedAt: a.finishedAt } : {}),
        });
          // Only this conversation's own tree; a row of another conversation is refused.
        const owned = (a: Row) => coordinator.node(a.rootId)?.threadId === fromThreadId;
        const reachable = (a: Row) => { const target = store.bot(a.assignee.botId); return !target || target.id === internalSender.id || canReach(internalSender, target); };
        if (!id) {
          const outstanding = coordinator.outstandingFor(fromThreadId).flatMap(n => { const row = coordinator.status(n.id)?.assignment; return row && reachable(row) ? [shape(row)] : []; });
          return json(res, 200, { outstanding });
        }
        if (internalCapability.delegatedThisTurn?.has(id)) {
          return json(res, 409, { error: `Assignment ${id} was handed out during this turn. Finish your response now so the teammate can work; its result returns to this conversation and resumes you. Do not check or wait for it until a later turn.` });
        }
        const waitMs = Math.min(Math.max(Number(url.searchParams.get("wait_ms")) || 0, 0), 240_000);
        const deadline = Date.now() + waitMs;
        const settled = new Set(["completed", "failed", "cancelled"]);
        for (;;) {
          requireActiveInternalCapability();
          const status = coordinator.status(id);
          if (!status) return json(res, 404, { error: "unknown assignment id" });
          if (!owned(status.assignment)) return json(res, 403, { error: "that assignment belongs to a different conversation" });
          if (!reachable(status.assignment)) return json(res, 403, { error: "Result withheld: team access changed while the teammate was working" });
          if (settled.has(status.assignment.status) || Date.now() >= deadline) {
            if (EXTERNAL && !status.assignment.parentId) {
              const lanes = new Map<string, { botId?: string; threadId?: string; runId?: string }>();
              for (const item of status.inbox) {
                if (item.deliveredAt !== undefined) continue;
                lanes.set(`${item.ownerBotId}\u0000${item.ownerThreadId}\u0000${item.ownerRunId}`, {
                  ...(item.ownerBotId !== undefined ? { botId: item.ownerBotId } : {}),
                  ...(item.ownerThreadId !== undefined ? { threadId: item.ownerThreadId } : {}),
                  ...(item.ownerRunId !== undefined ? { runId: item.ownerRunId } : {}),
                });
              }
              for (const lane of lanes.values()) coordinator.poll(lane);
            }
            const current = coordinator.status(id) ?? status;
            return json(res, 200, { assignment: shape(current.assignment), children: current.children.map(shape), inbox: current.inbox });
          }
          await new Promise((wake) => setTimeout(wake, 500));
        }
      }
      if (method === "POST" && path === "/api/internal/coordinate-bots") {
        const parsed = z.object({
          groupId: z.string().min(1).max(128).optional(),
          botIds: z.array(z.string().min(1).max(128)).min(1).max(4).refine(ids => new Set(ids).size === ids.length),
          message: z.string().trim().min(1).max(4000),
          reason: z.string().trim().max(200).optional(),
          rework: z.boolean().default(false),
          thread: z.string().trim().min(1).max(128).default("standing"), title: z.string().trim().max(80).refine(fitsOnOneLine).optional(),
          reply: z.enum(["resume", "none"]).default("resume"),
          consult: z.boolean().default(false),
          inMyFolder: z.boolean().optional(),
          done_when: z.string().trim().max(1000).optional(), answers: z.string().trim().min(1).max(128).optional(),
        }).safeParse(await readInternalBody());
        if (!parsed.success) return json(res, 400, { error: "Provide 1-4 distinct botIds and a message of 1-4000 characters; thread is standing, new or the id of a thread you opened on that teammate, title one line of at most 80 characters, reply is resume or none, consult is a boolean, done_when at most 1000 characters." });
        const { groupId, botIds, message, reason, rework, thread, title, reply, consult, inMyFolder, done_when: doneWhen, answers } = parsed.data;
        const result = await coordinateBots({ groupId, botIds, message, reason: reason || undefined, rework, thread, title: title || undefined, reply, consult, inMyFolder, doneWhen: doneWhen || undefined, ...(answers ? { answers } : {}) });
        return json(res, result.status, result.body);
      }
      return PASS;
    },
  };
}
