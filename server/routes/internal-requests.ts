import { z } from "zod";
import { appendDecision } from "../decision-log.ts";
import type { readBody } from "../harness/http.ts";
import type { ModelRequestService } from "../model-requests.ts";
import type { ProfileRequestService } from "../profile-requests.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import type { TeamSetupRequestService } from "../team-setup-requests.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface InternalRequestDeps<C> {
  dataDir: string;
  store: Pick<Store, "bot">;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  profileRequests: Pick<ProfileRequestService, "submit">;
  modelRequests: Pick<ModelRequestService, "submit">;
  teamSetupRequests: Pick<TeamSetupRequestService, "submit" | "submitDeletion">;
  internalCapabilityIsActive(capability: C): boolean;
}

export interface InternalRequestCaller<C> {
  internalCapability: C;
  readInternalBody(): ReturnType<typeof readBody>;
}

/** A bot asks to change a profile or a model, and a Chief asks to set up its team or delete a bot: applied at once or through a card. */
export function createInternalRequestRoutes<C extends { threadId: string; botId: string }>(deps: InternalRequestDeps<C>) {
  const { dataDir: DATA_DIR, store, connectorThread, profileRequests, modelRequests, teamSetupRequests, internalCapabilityIsActive } = deps;
  const profile = ({ readInternalBody }: Pick<InternalRequestCaller<C>, "readInternalBody">): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/profile-requests") {
        const parsed = z.object({
          fromBotId: z.string().min(1).max(128),
          fromThreadId: z.string().min(1).max(128),
          forBotId: z.string().max(128).optional(),
          changes: z.unknown(),
          reason: z.unknown(),
        }).strict().safeParse(await readInternalBody());
        if (!parsed.success) return json(res, 400, { error: "invalid profile proposal" });
        const body = parsed.data;
        const from = store.bot(body.fromBotId);
        if (!from) return json(res, 403, { error: "unknown sender" });
        const owner = connectorThread(from.id, body.fromThreadId);
        if (!owner) return json(res, 403, { error: "source conversation does not belong to sender" });
        const targetBotId = body.forBotId?.trim() || from.id;
        const proposed = profileRequests.submit({
          botId: from.id,
          threadId: body.fromThreadId,
          targetBotId,
          changes: body.changes,
          reason: body.reason,
          from: owner.group ? { botId: from.id, name: from.name, color: from.color } : undefined,
        });
        appendDecision(DATA_DIR, {
          threadId: body.fromThreadId, requestId: proposed.requestId, botId: from.id, botName: from.name,
          tool: "update_profile", summary: proposed.detail, decision: proposed.state === "applied" ? "auto-approved" : "card-shown",
          source: proposed.state === "applied" ? proposed.appliedBy ?? "full-access" : "profile",
        });
        return json(res, 201, proposed);
      }
      if (method === "POST" && path === "/api/internal/model-requests") {
        const parsed = z.object({
          fromBotId: z.string().min(1).max(128),
          fromThreadId: z.string().min(1).max(128),
          forBotId: z.string().max(128).optional(),
          modelSelection: z.unknown(),
          reason: z.unknown(),
        }).strict().safeParse(await readInternalBody());
        if (!parsed.success) return json(res, 400, { error: "invalid model proposal" });
        const body = parsed.data;
        const from = store.bot(body.fromBotId);
        if (!from) return json(res, 403, { error: "unknown sender" });
        const owner = connectorThread(from.id, body.fromThreadId);
        if (!owner) return json(res, 403, { error: "source conversation does not belong to sender" });
        const proposed = modelRequests.submit({
          botId: from.id,
          threadId: body.fromThreadId,
          targetBotId: body.forBotId?.trim() || from.id,
          selection: body.modelSelection,
          reason: body.reason,
          from: owner.group ? { botId: from.id, name: from.name, color: from.color } : undefined,
        });
        appendDecision(DATA_DIR, {
          threadId: body.fromThreadId, requestId: proposed.requestId, botId: from.id, botName: from.name,
          tool: "update_model", summary: proposed.detail, decision: proposed.state === "applied" ? "auto-approved" : "card-shown",
          source: proposed.state === "applied" ? proposed.appliedBy ?? "full-access" : "model",
        });
        return json(res, 201, proposed);
      }
      return PASS;
    };
  const teamSetup = ({ internalCapability, readInternalBody }: InternalRequestCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/team-setup-requests") {
        const parsed = z.object({ fromBotId: z.string().optional(), fromThreadId: z.string().optional(), plan: z.unknown() }).strict().safeParse(await readInternalBody());
        if (!parsed.success) return json(res, 400, { error: "Invalid team setup request" });
        const chief = store.bot(internalCapability.botId)!;
        const owner = connectorThread(chief.id, internalCapability.threadId);
        if (!owner) return json(res, 403, { error: "Source conversation no longer belongs to the Chief" });
        const proposed = await teamSetupRequests.submit({ botId: chief.id, threadId: internalCapability.threadId, plan: parsed.data.plan,
          canCommit: () => internalCapabilityIsActive(internalCapability),
          ...(owner.group ? { from: { botId: chief.id, name: chief.name, color: chief.color } } : {}) });
        if (proposed.state === "applied" || proposed.state === "pending") appendDecision(DATA_DIR, { threadId: internalCapability.threadId, requestId: proposed.requestId, botId: chief.id,
          tool: "set_up_team", summary: proposed.detail, decision: proposed.state === "applied" ? "auto-approved" : "card-shown",
          source: "appliedBy" in proposed ? proposed.appliedBy : "profile" });
        return json(res, 201, proposed);
      }
      if (method === "POST" && path === "/api/internal/bot-deletion-requests") {
        const parsed = z.object({ fromBotId: z.string().optional(), fromThreadId: z.string().optional(), targetBotId: z.string().min(1), reason: z.string().trim().min(1).max(500) }).strict().safeParse(await readInternalBody());
        if (!parsed.success) return json(res, 400, { error: "An exact bot id and deletion reason are required" });
        const chief = store.bot(internalCapability.botId)!;
        const owner = connectorThread(chief.id, internalCapability.threadId);
        if (!owner) return json(res, 403, { error: "Source conversation no longer belongs to the Chief" });
        const proposed = await teamSetupRequests.submitDeletion({ botId: chief.id, threadId: internalCapability.threadId, targetBotId: parsed.data.targetBotId, reason: parsed.data.reason,
          canCommit: () => internalCapabilityIsActive(internalCapability),
          ...(owner.group ? { from: { botId: chief.id, name: chief.name, color: chief.color } } : {}) });
        if (proposed.state === "applied" || proposed.state === "pending") appendDecision(DATA_DIR, { threadId: internalCapability.threadId, requestId: proposed.requestId, botId: chief.id,
          tool: "delete_bot", summary: proposed.detail, decision: proposed.state === "applied" ? "auto-approved" : "card-shown",
          source: "appliedBy" in proposed ? proposed.appliedBy : "profile" });
        return json(res, 201, proposed);
      }
      return PASS;
    };
  return { profile, teamSetup };
}
