import { recallCrossingLabel, claimRecallCrossings } from "../recall-disclosure.ts";
import { parseSince, parseUntil } from "../recent-work.ts";
import { readMessageText, recallMessages, recentMessages } from "../message-db.ts";
import type { CloudTeamHost } from "../host/cloud-team-host.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import type { TeamMemory } from "../team-memory.ts";
import { searchMemoryFiles } from "../workspace.ts";
import { PASS, type RouteHandler } from "./table.ts";

const SESSION_READ_MAX_CHARS = 8_000;

export interface InternalRecallDeps<C extends { threadId: string }> {
  store: Pick<Store, "bot" | "groupByThread" | "taskByThread" | "appendMessage">;
  connectorThread(botId: string, threadId: string): unknown;
  recallThreads(from: BotRecord, capability: C): { roomByThread: Map<string, GroupRecord>; ownThreads: string[] };
  threadLanguage(threadId: string): string | undefined;
  teamHost: Pick<CloudTeamHost, "memoryIds">;
  teamMemory: Pick<TeamMemory, "search">;
}

/** session_search and session_read: a bot's recall over its own conversations, memory files and the team's memory. */
export function createInternalRecallRoutes<C extends { threadId: string }>(deps: InternalRecallDeps<C>): (capability: C) => RouteHandler {
  const { store, connectorThread, recallThreads, threadLanguage, teamHost, teamMemory } = deps;
  return (internalCapability) =>
    async ({ res, url, path, method, json }) => {
      // session_search searches the calling bot's own threads only: search across bots would be an isolation change.
      const discloseRecall = (bot: BotRecord, roomThreadId: string, sourceThreadIds: readonly string[]): void => {
        const crossing = claimRecallCrossings(roomThreadId, sourceThreadIds);
        if (!crossing.count) return;
        store.appendMessage(roomThreadId, {
          role: "bot",
          kind: "activity",
          from: { botId: bot.id, name: bot.name, color: bot.color },
          tool: { name: recallCrossingLabel(bot.name, crossing.count, threadLanguage(roomThreadId)), ok: true },
        });
      };
      if (method === "GET" && path === "/api/internal/session-search") {
        const fromBotId = String(url.searchParams.get("fromBotId") ?? "");
        const from = store.bot(fromBotId);
        if (!from) return json(res, 403, { error: "unknown sender" });
        const fromThreadId = internalCapability.threadId;
        if (!connectorThread(from.id, fromThreadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const q = String(url.searchParams.get("q") ?? "").trim();
        const now = Date.now();
        const sinceRaw = url.searchParams.get("since");
        const untilRaw = url.searchParams.get("until");
        const since = sinceRaw ? parseSince(sinceRaw, now) : null;
        const until = untilRaw ? parseUntil(untilRaw, now) : null;
        if (sinceRaw && since === null) return json(res, 400, { error: "since must be a date, or a span like 24h, 3d, today, yesterday" });
        if (untilRaw && until === null) return json(res, 400, { error: "until must be a date, or a span like 24h, 3d, today, yesterday" });
        if (!q && since === null) return json(res, 400, { error: "q or since is required" });
        const range = since !== null || until !== null
          ? { ...(since !== null ? { since } : {}), ...(until !== null ? { until } : {}) }
          : undefined;
        const rawLimit = Number(url.searchParams.get("limit"));
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.trunc(rawLimit), 25) : 12;
        const scope = url.searchParams.get("scope") ?? "all";
        if (scope !== "all" && scope !== "conversations" && scope !== "memory" && scope !== "team") {
          return json(res, 400, { error: "scope must be all, conversations, memory, or team" });
        }
        const memoryHits = scope === "conversations" || scope === "team" || !q || from.memoryEnabled === false ? [] : teamHost.memoryIds(from.id, fromThreadId).flatMap((id) => searchMemoryFiles(id, q, limit)).slice(0, limit);
        if (scope === "memory" || scope === "team") return json(res, 200, { hits: [], memoryHits, teamHits: scope === "team" ? teamMemory.search(from.section, q, limit, range) : [] });
        const { roomByThread, ownThreads } = recallThreads(from, internalCapability);
        const inRoom = Boolean(store.groupByThread(fromThreadId));
        const found = q ? recallMessages(q, ownThreads, limit, range) : recentMessages(ownThreads, range ?? {}, limit);
        const hits = found.map((hit) => {
          const room = roomByThread.get(hit.threadId);
          return {
            ...hit,
            task: room
              ? (room.tasks ?? []).find((task) => task.threadId === hit.threadId)?.title
              : store.taskByThread(from.id, hit.threadId)?.title,
            ...(room ? { room: room.name } : {}),
            current: hit.threadId === fromThreadId,
            crossed: inRoom && !room && hit.threadId !== fromThreadId,
          };
        });
        if (inRoom) {
          discloseRecall(from, fromThreadId, hits.filter((hit) => hit.crossed).map((hit) => hit.threadId));
        }
        return json(res, 200, { hits, memoryHits, teamHits: scope === "conversations" ? [] : teamMemory.search(from.section, q, limit, range) });
      }
      // Reading one message: an id from another bot's thread reads as missing, not forbidden, so the id space leaks nothing.
      if (method === "GET" && path === "/api/internal/session-read") {
        const fromBotId = String(url.searchParams.get("fromBotId") ?? "");
        const from = store.bot(fromBotId);
        if (!from) return json(res, 403, { error: "unknown sender" });
        const fromThreadId = internalCapability.threadId;
        if (!connectorThread(from.id, fromThreadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const threadId = String(url.searchParams.get("threadId") ?? "").trim();
        const messageId = String(url.searchParams.get("messageId") ?? "").trim();
        if (!threadId || !messageId) return json(res, 400, { error: "threadId and messageId are required" });
        const recall = recallThreads(from, internalCapability);
        const own = recall.ownThreads.includes(threadId);
        const message = own ? readMessageText(threadId, messageId) : null;
        if (!message) return json(res, 404, { error: "no such message in your conversations" });
        const readInRoom = Boolean(store.groupByThread(fromThreadId));
        const readCrossed = readInRoom && threadId !== fromThreadId && !recall.roomByThread.has(threadId);
        if (readCrossed) discloseRecall(from, fromThreadId, [threadId]);
        return json(res, 200, {
          ...message,
          crossed: readCrossed,
          text: message.text.length > SESSION_READ_MAX_CHARS ? `${message.text.slice(0, SESSION_READ_MAX_CHARS)}…` : message.text,
          task: store.taskByThread(from.id, threadId)?.title,
        });
      }
      return PASS;
    };
}
