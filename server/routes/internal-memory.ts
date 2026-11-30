import { z } from "zod";
import { sameAudience } from "../bot-visibility.ts";
import { cloudHomeLendingRefusal } from "../cloud-lending.ts";
import type { DirectApply } from "../direct-apply.ts";
import type { readBody } from "../harness/http.ts";
import type { CloudTeamHost } from "../host/cloud-team-host.ts";
import type { createLendingMemory } from "../lending-memory.ts";
import { botMemoryUpdate, ownersOwnAsk } from "../memory-forget.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import { TEAM_MEMORY_KINDS, type TeamMemoryKind } from "../team-memory.ts";
import type { createTeamMemoryRequests } from "../team-memory-requests.ts";
import { appendMemoryLog } from "../workspace.ts";
import { PASS, type RouteHandler } from "./table.ts";

type MemoryOptions = Parameters<typeof botMemoryUpdate>[2];

export interface InternalMemoryDeps<C extends { threadId: string }> {
  cloudPersonal: boolean;
  /** Cloud team when set; null elsewhere. */
  cloudTeam: unknown;
  store: Pick<Store, "groupByThread" | "activePath" | "bot">;
  cloudLendingTurn(capability: C): Parameters<typeof cloudHomeLendingRefusal>[0];
  roomFeedsBot(room: GroupRecord, bot: BotRecord): boolean;
  lendingMemory: Pick<ReturnType<typeof createLendingMemory>, "trustedWrite"> | null;
  teamHost: Pick<CloudTeamHost, "layer" | "privateTo">;
  aboutMeFacts: NonNullable<MemoryOptions["aboutMe"]>;
  personPreference: { target(turn: C, bot: BotRecord): MemoryOptions["prefer"] };
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  teamMemoryRequests: Pick<ReturnType<typeof createTeamMemoryRequests>, "submit">;
  appliesDirectly(botId: string, threadId: string): DirectApply | null;
}

export interface InternalMemoryCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  memorySource(): string;
}

/** memory_update and memory_log write the calling bot's own notes; team_memory proposes a section-wide fact. */
export function createInternalMemoryRoutes<C extends { threadId: string }>(deps: InternalMemoryDeps<C>) {
  const {
    cloudPersonal: CLOUD_PERSONAL, cloudTeam: CLOUD_TEAM, store, cloudLendingTurn, roomFeedsBot, lendingMemory, teamHost, aboutMeFacts,
    personPreference, connectorThread, teamMemoryRequests, appliesDirectly,
  } = deps;
  const own = ({ internalCapability, internalSender, readInternalBody, memorySource }: InternalMemoryCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if ((path === "/api/internal/memory" || path === "/api/internal/memory/log") && method === "POST") {
        // On a Cloud home only a provably-owner conversation writes memory: it loads into the owner's turns and can reach a lent Mac.
        if (CLOUD_PERSONAL && cloudHomeLendingRefusal(cloudLendingTurn(internalCapability)) !== null) {
          return json(res, 403, { error: "Notes can only be saved from a conversation that only the owner of this Cloud has written in." });
        }
        if (internalSender.memoryEnabled === false) {
          return json(res, 403, { error: "Memory is disabled for this bot." });
        }
        const room = store.groupByThread(internalCapability.threadId);
        if (room && !roomFeedsBot(room, internalSender)) {
          return json(res, 403, { error: "This room is visible to fewer people than you are, so notes from it can't go into your memory. Keep them in the room." });
        }
      }
      const ownersWrite = <T,>(write: () => T): T => lendingMemory ? lendingMemory.trustedWrite(internalSender.id, write) : write();
      if (method === "POST" && path === "/api/internal/memory") {
        const body = await readInternalBody();
        const ownersAsk = CLOUD_TEAM || (!store.groupByThread(internalCapability.threadId) && ownersOwnAsk(store.activePath(internalCapability.threadId)));
        const result = ownersWrite(() => botMemoryUpdate(teamHost.layer(internalSender.id, internalCapability.threadId), body, { source: memorySource(), aboutMe: ownersAsk ? aboutMeFacts : null,
          prefer: body?.action === "prefer" ? personPreference.target(internalCapability, internalSender) : null }));
        return json(res, result.ok ? 200 : result.code === "conflict" ? 409 : 400, result);
      }
      if (method === "POST" && path === "/api/internal/memory/log") {
        const body = await readInternalBody();
        const result = ownersWrite(() => appendMemoryLog(teamHost.layer(internalSender.id, internalCapability.threadId), body.text, { source: memorySource() }));
        return json(res, result.ok ? 200 : 400, result);
      }
      return PASS;
    };
  const team = ({ readInternalBody }: Pick<InternalMemoryCaller<C>, "readInternalBody">): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/team-memory") {
        const parsed = z.object({
          fromBotId: z.string().min(1).max(128),
          fromThreadId: z.string().min(1).max(128),
          kind: z.string(),
          key: z.string().max(240).optional(),
          name: z.string(),
          detail: z.string(),
          aliases: z.array(z.string()).optional(),
        }).strict().safeParse(await readInternalBody());
        if (!parsed.success) return json(res, 400, { error: "invalid team memory proposal" });
        const body = parsed.data;
        const from = store.bot(body.fromBotId);
        if (!from) return json(res, 403, { error: "unknown sender" });
        const owner = connectorThread(from.id, body.fromThreadId);
        if (!owner) return json(res, 403, { error: "source conversation does not belong to sender" });
        if (!sameAudience(from.visibility, undefined) || (owner.group && !roomFeedsBot(owner.group, from)) || teamHost.privateTo(body.fromThreadId)) {
          return json(res, 403, { error: "restricted conversations cannot publish section-wide memory; ask an admin to add it. A preference of the person's own goes in their About me with memory_update action=prefer." });
        }
        if (!(TEAM_MEMORY_KINDS as readonly string[]).includes(body.kind)) {
          return json(res, 400, { error: `kind must be one of ${TEAM_MEMORY_KINDS.join(", ")}` });
        }
        try {
          const input = { key: body.key, kind: body.kind as TeamMemoryKind, name: body.name, detail: body.detail, aliases: body.aliases };
          const submitted = teamMemoryRequests.submit(from, body.fromThreadId, Boolean(owner.group), input, appliesDirectly(from.id, body.fromThreadId));
          return json(res, submitted.status, submitted.body);
        } catch (error) {
          return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      return PASS;
    };
  return { own, team };
}
