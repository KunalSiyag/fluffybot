import { chiefLevel } from "../chief-level.ts";
import type { readBody } from "../harness/http.ts";
import type { createChiefNotices } from "../host/chief-notices.ts";
import type { CloudTeamHost } from "../host/cloud-team-host.ts";
import type { createRoomAccess } from "../host/room-access.ts";
import { canManage, peerStatus, peerStatusWords, reachablePeers } from "../peer-roster.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface InternalPeerDeps {
  /** Cloud team when set; null elsewhere. */
  cloudTeam: unknown;
  store: Pick<Store, "bot" | "bots" | "groups" | "groupByThread" | "taskByThread" | "appendMessage">;
  teamHost: Pick<CloudTeamHost, "readableFrom">;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  roomPostEligibility(bot: BotRecord, group: GroupRecord, fromThreadId: string): { ok: true } | { ok: false; status: number; error: string };
  roomHandoffProblem: ReturnType<typeof createRoomAccess>["roomHandoffProblem"];
  retryThread: ReturnType<typeof createChiefNotices>["retryThread"];
  isUnattended(botId?: string | null, threadId?: string): boolean;
}

export interface InternalPeerCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
}

/** list_bots, the rooms a bot can post to, the rooms and bots it can coordinate with, and a Chief's retry of a teammate's thread. */
export function createInternalPeerRoutes<C extends { threadId: string }>(deps: InternalPeerDeps) {
  const { cloudTeam: CLOUD_TEAM, store, teamHost, connectorThread, roomPostEligibility, roomHandoffProblem, retryThread, isUnattended } = deps;
  const agents = ({ internalSender }: Pick<InternalPeerCaller<C>, "internalSender">): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "GET" && path === "/api/internal/agents") {
        const sender = internalSender;
        const bots = reachablePeers(store.bots, sender)
          .map((b) => {
            const status = peerStatus(b.activity, b.busy);
            return {
              id: b.id,
              name: b.name,
              section: b.section?.trim() || "",
              model: b.modelSelection.model,
              busy: !!b.busy,
              status,
              statusText: peerStatusWords(status),
              title: b.title || undefined,
              description: b.description || undefined,
            };
          });
        return json(res, 200, { bots });
      }
      return PASS;
    };
  const rooms = ({ internalCapability, internalSender }: Pick<InternalPeerCaller<C>, "internalCapability" | "internalSender">): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "GET" && path === "/api/internal/rooms") {
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        if (!connectorThread(from.id, fromThreadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const rooms: Array<{ id: string; name: string; members: string[] }> = [];
        const unpostable: Array<{ name: string; reason: string }> = [];
        for (const group of store.groups) {
          if (group.dm || !group.memberIds.includes(from.id)) continue;
          const eligibility = roomPostEligibility(from, group, fromThreadId);
          if (!eligibility.ok) {
            unpostable.push({ name: group.name, reason: eligibility.error });
            continue;
          }
          rooms.push({
            id: group.id,
            name: group.name,
            members: group.memberIds
              .map((id) => store.bot(id))
              .filter((member): member is BotRecord => Boolean(member))
              .map((member) => member.name),
          });
        }
        return json(res, 200, { rooms: rooms.slice(0, 50), unpostable: unpostable.slice(0, 50) });
      }
      return PASS;
    };
  const roomTargets = ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability }: InternalPeerCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "GET" && path === "/api/internal/room-targets") {
        const source = store.groupByThread(internalCapability.threadId);
        if (source && (source.dm || !source.memberIds.includes(internalSender.id))) {
          return json(res, 403, { error: "Coordination needs a room you are a member of, or your own conversation." });
        }
        const address = { groupId: source?.id, threadId: internalCapability.threadId, botId: internalSender.id };
        const problem = roomHandoffProblem(address);
        if (problem) return json(res, 403, { error: problem });
        const rooms = store.groups.filter(g => !g.dm).map(g => ({
          id: g.id, name: g.name, workingFolder: g.cwd || null,
          members: g.memberIds.map(id => store.bot(id)).filter(b => b && b.id !== internalSender.id &&
            !roomHandoffProblem({ groupId: g.id, threadId: g.id === source?.id ? address.threadId : g.threadId, botId: b.id }, address))
            .map(b => ({ id: b!.id, name: b!.name, title: b!.title, busy: b!.busy })),
        })).filter(g => g.members.length);
        return json(res, 200, { currentRoom: source ? { id: source.id, name: source.name, workingFolder: source.cwd || null } : null,
          bots: reachablePeers(store.bots, internalSender).map(bot => ({ id: bot.id, name: bot.name, title: bot.title, section: bot.section, busy: bot.busy })),
          rooms, note: "Each bot uses its own environment and permissions. Files are not transferred: pass absolute paths only when accessible to the recipient, otherwise pass the content." });
      }
      if (method === "POST" && path === "/api/internal/retry-thread") {
        const body = await readInternalBody();
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        if (!chiefLevel(from) || from.hidden) return json(res, 403, { error: "only a Chief of Staff can retry a teammate's thread" });
        // `toBotId`/`toThreadId`: the guard above reads bare botId/threadId as the caller's own identity.
        const botId = typeof body.toBotId === "string" ? body.toBotId : "";
        const threadId = typeof body.toThreadId === "string" ? body.toThreadId : "";
        const note = typeof body.note === "string" ? body.note.trim() : "";
        const target = store.bot(botId);
        if (!target || target.id === from.id) return json(res, 404, { error: "no such teammate" });
        if (!canManage(from, target)) {
          return json(res, 403, { error: "that bot is not on this Chief's team — call list_bots for the ones you can reach" });
        }
        if (store.groupByThread(threadId)) return json(res, 400, { error: "that is a room thread — use coordinate_bots in the room instead" });
        const task = store.taskByThread(target.id, threadId);
        if (!task || (CLOUD_TEAM && !teamHost.readableFrom(fromThreadId)(threadId))) return json(res, 404, { error: "no such thread on that bot" });
        requireActiveInternalCapability();
        try {
          await retryThread({ chief: from, bot: target, threadId, note, unattended: isUnattended(from.id, fromThreadId) });
        } catch (error) {
          return json(res, 409, { error: error instanceof Error ? error.message : String(error) });
        }
        store.appendMessage(fromThreadId, {
          role: "bot",
          kind: "activity",
          tool: { name: `Retried ${target.name}'s thread #${task.title}`, ok: true },
          threadRef: { botId: target.id, threadId, title: task.title },
        });
        return json(res, 200, { started: true, message: `${target.name}'s thread #${task.title} is running again. Its result stays in that thread; you are not woken for it — check later with list_threads or session_search if you need to.` });
      }
      return PASS;
    };
  return { agents, rooms, roomTargets };
}
