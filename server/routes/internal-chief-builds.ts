import { z } from "zod";
import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile.ts";
import { validateBotCwd } from "../bot-cwd.ts";
import { fitsOnOneLine } from "../bot-profile.ts";
import { chiefLevel } from "../chief-level.ts";
import type { AppConfig } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { appendDecision } from "../decision-log.ts";
import { deciderReady } from "../decider/index.ts";
import type { readBody } from "../harness/http.ts";
import type { createBotNameClash } from "../host/bot-name-clash.ts";
import type { hostedModelPolicy } from "../hosted-models.ts";
import { reachablePeers } from "../peer-roster.ts";
import { redactSecretsInText } from "../redact.ts";
import { sectionKey, type BotRecord, type GroupRecord, type Store } from "../store.ts";
import type { TeamSetupRequestService } from "../team-setup-requests.ts";
import { PASS, type RouteHandler } from "./table.ts";

const MAX_CREATED_BOTS_PER_TURN = 4;
const MAX_CREATED_BOT_INSTRUCTIONS = 4_000;

export interface InternalChiefBuildDeps<C> {
  cfg: AppConfig;
  dataDir: string;
  store: Pick<Store, "bot" | "bots" | "group">;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  defaultSelection(): Promise<ModelSelection>;
  checkedModelSelection(raw: unknown, current: undefined, requireAvailableModel: boolean):
    { ok: true; selection: ModelSelection } | { ok: false; status: number; error: string };
  hostedModels: ReturnType<typeof hostedModelPolicy>;
  internalCapabilityIsActive(capability: C): boolean;
  teamSetupRequests: Pick<TeamSetupRequestService, "submit">;
  botNameClash: Pick<ReturnType<typeof createBotNameClash>, "warning">;
  peerReviewRequired(bot: BotRecord, threadId: string): boolean;
  createChannel(value: unknown): GroupRecord;
  updateChannel(groupId: string, value: unknown): GroupRecord;
  maxWorkspaceBots: number;
}

export interface InternalChiefBuildCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
}

/** A Chief of Staff adds a bot to its team, and creates or manages the rooms of its own department. */
export function createInternalChiefBuildRoutes<C extends { botId: string; threadId: string; createdBots: number; createdRooms?: number }>(
  deps: InternalChiefBuildDeps<C>,
) {
  const {
    cfg, dataDir: DATA_DIR, store, connectorThread, defaultSelection, checkedModelSelection, hostedModels, internalCapabilityIsActive, teamSetupRequests,
    botNameClash, peerReviewRequired, createChannel, updateChannel, maxWorkspaceBots: MAX_WORKSPACE_BOTS,
  } = deps;
  return ({ internalCapability, internalSender, readInternalBody }: InternalChiefBuildCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/create-bot") {
        const body = await readInternalBody();
        const chief = internalSender;
        const fromThreadId = internalCapability.threadId;
        const owner = connectorThread(chief.id, fromThreadId);
        if (!owner) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        if (!chiefLevel(chief)) {
          return json(res, 403, { error: "only a section's Chief of Staff can create operator bots" });
        }
        if (internalCapability.createdBots >= MAX_CREATED_BOTS_PER_TURN) {
          return json(res, 429, { error: `You can create at most ${MAX_CREATED_BOTS_PER_TURN} bots in one turn. Use the team you have before adding more.` });
        }
        if (store.bots.length >= MAX_WORKSPACE_BOTS) {
          return json(res, 409, { error: `this workspace is limited to ${MAX_WORKSPACE_BOTS} bots` });
        }
        const name = String(body.name ?? "").trim();
        const role = String(body.role ?? "").trim();
        const instructions = String(body.instructions ?? "").trim();
        if (!name || !role || !instructions) {
          return json(res, 400, { error: "name, role, and instructions are required" });
        }
        if (name.length > 80) return json(res, 400, { error: "name must be at most 80 characters" });
        if (role.length > 120) return json(res, 400, { error: "role must be at most 120 characters" });
        // Both fields are quoted into every other room member's system prompt, one line each.
        if (!fitsOnOneLine(name)) return json(res, 400, { error: "name must fit on one line" });
        if (!fitsOnOneLine(role)) return json(res, 400, { error: "role must fit on one line" });
        if (instructions.length > MAX_CREATED_BOT_INSTRUCTIONS) {
          return json(res, 400, { error: `instructions must be at most ${MAX_CREATED_BOT_INSTRUCTIONS} characters; these are ${instructions.length}. Shorten them to what this bot does and how it works, or create it with propose_team_setup, where soul takes up to ${BOT_PROFILE_LIMITS.soul} bytes.` });
        }
        let selection: ModelSelection;
        if (body.modelSelection === undefined) {
          selection = await defaultSelection();
        } else {
          const checked = checkedModelSelection(body.modelSelection, undefined, true);
          if (!checked.ok) return json(res, checked.status, { error: checked.error });
          selection = checked.selection;
        }
        if (hostedModels && !hostedModels.allows(selection)) return json(res, 400, { error: hostedModels.error() });
        let cwd: string | undefined;
        if (body.cwd !== undefined) {
          const checkedCwd = validateBotCwd(body.cwd);
          if (!checkedCwd.ok) return json(res, 400, { error: checkedCwd.error });
          cwd = checkedCwd.cwd ?? undefined;
        }
        // Discovery can yield; check current authority and capacity again before writing.
        if (store.bot(chief.id) !== chief || chief.hidden || !chiefLevel(chief) || !connectorThread(chief.id, fromThreadId)) {
          return json(res, 403, { error: "only an active Chief of Staff can create operator bots" });
        }
        if (internalCapability.createdBots >= MAX_CREATED_BOTS_PER_TURN) {
          return json(res, 429, { error: `You can create at most ${MAX_CREATED_BOTS_PER_TURN} bots in one turn. Use the team you have before adding more.` });
        }
        if (store.bots.length >= MAX_WORKSPACE_BOTS) return json(res, 409, { error: `this workspace is limited to ${MAX_WORKSPACE_BOTS} bots` });
        const duplicate = store.bots.find(
          (candidate) =>
            !candidate.hidden &&
            sectionKey(candidate.section) === sectionKey(chief.section) &&
            candidate.name.trim().toLowerCase() === name.toLowerCase(),
        );
        if (duplicate) {
          return json(res, 409, { error: `@${duplicate.name} already exists in this section; use list_bots` });
        }
        const summary = instructions.split("\n").find((line) => line.trim())?.trim() ?? "";
        const setup = {
          botId: chief.id,
          threadId: fromThreadId,
          canCommit: () => internalCapabilityIsActive(internalCapability),
          ...(owner.group ? { from: { botId: chief.id, name: chief.name, color: chief.color } } : {}),
          plan: {
            reason: `Add @${name} (${role}) to the team.`,
            operations: [{
              action: "create",
              key: "create_bot",
              fields: {
                name,
                title: role,
                description: summary.length > 200 ? `${summary.slice(0, 199).trimEnd()}…` : summary,
                soul: instructions,
                modelSelection: selection,
                ...(cwd !== undefined ? { cwd } : {}),
              },
            }],
          },
        };
        const proposed = await teamSetupRequests.submit(setup);
        if (proposed.state === "applied" || proposed.state === "pending") {
          internalCapability.createdBots += 1;
          appendDecision(DATA_DIR, { threadId: fromThreadId, requestId: proposed.requestId, botId: chief.id,
            tool: "create_bot", summary: proposed.detail, decision: proposed.state === "applied" ? "auto-approved" : "card-shown",
            source: "appliedBy" in proposed ? proposed.appliedBy : "profile" });
        }
        if (proposed.state === "pending") return json(res, 201, proposed);
        const createdId = "result" in proposed ? proposed.result.bots.find((bot) => bot.action === "created")?.id : undefined;
        const created = createdId ? store.bot(createdId) : undefined;
        if (!created) return json(res, 201, proposed);
        return json(res, 201, {
          ...proposed,
          id: created.id,
          name: created.name,
          title: created.title,
          section: created.section || "General",
          model: created.modelSelection.model,
          modelSelection: created.modelSelection, ...(botNameClash.warning(created.name) ? { warning: botNameClash.warning(created.name) } : {}),
        });
      }
      if (method === "POST" && (path === "/api/internal/create-room" || path === "/api/internal/manage-room")) {
        const body = await readInternalBody();
        const chief = store.bot(internalCapability.botId)!;
        if (chief.hidden || !chiefLevel(chief) || !connectorThread(chief.id, internalCapability.threadId)) {
          return json(res, 403, { error: "only an active section Chief of Staff can manage rooms" });
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json(res, 400, { error: "room request must be a JSON object" });
        }
        if (peerReviewRequired(chief, internalCapability.threadId)) {
          return json(res, 403, { error: "peer approval is required; ask the user to make this room change" });
        }
        // A Chief gathers only bots it can reach; which department a room is filed in is the person's choice.
        const allowedIds = new Set([chief.id, ...reachablePeers(store.bots, chief).map((bot) => bot.id)]);
        const allowedRoster = (ids: string[]) => ids.includes(chief.id) && ids.every((id) => allowedIds.has(id));
        if (body.section !== undefined && (typeof body.section !== "string" || sectionKey(body.section) !== sectionKey(chief.section))) {
          return json(res, 403, { error: "rooms stay in your own department; ask the person to move them" });
        }
        if (path === "/api/internal/create-room") {
          if ((internalCapability.createdRooms ?? 0) >= 4) {
            return json(res, 429, { error: "you can create at most 4 rooms in one turn" });
          }
          const parsed = z.object({
            fromBotId: z.string().optional(), fromThreadId: z.string().optional(),
            name: z.string().trim().min(1).max(100), memberIds: z.array(z.string()).min(1).max(100),
            section: z.string().optional(), bulletin: z.string().max(12_000).optional(),
          }).strict().safeParse(body);
          if (!parsed.success) return json(res, 400, { error: "provide a room name, memberIds, and optional bulletin (at most 12000 characters)" });
          const memberIds = [...new Set([chief.id, ...parsed.data.memberIds])];
          if (!allowedRoster(memberIds)) {
            return json(res, 403, { error: "include yourself and only active bots you can reach (list_bots)" });
          }
          const group = createChannel({
            name: redactSecretsInText(parsed.data.name), memberIds, section: chief.section,
            setup: {
              bulletin: redactSecretsInText(parsed.data.bulletin ?? ""),
              defaultResponder: deciderReady(cfg, "roomRouting") ? { kind: "auto", fallbackBotId: chief.id } : { kind: "member", botId: chief.id },
            },
          });
          internalCapability.createdRooms = (internalCapability.createdRooms ?? 0) + 1;
          return json(res, 201, { id: group.id, name: group.name, section: group.section || "General", memberIds: group.memberIds, memberCount: group.memberIds.length });
        }
        const parsed = z.object({
          fromBotId: z.string().optional(), fromThreadId: z.string().optional(),
          roomId: z.string(), action: z.enum(["add_members", "remove_members", "set_members", "rename", "set_bulletin"]),
          memberIds: z.array(z.string()).min(1).max(100).optional(),
          name: z.string().trim().min(1).max(100).optional(), bulletin: z.string().max(12_000).optional(),
        }).strict().safeParse(body);
        if (!parsed.success) return json(res, 400, { error: "provide roomId and a supported room action; section moves are user-only" });
        const room = store.group(parsed.data.roomId);
        if (!room || room.dm || sectionKey(room.section) !== sectionKey(chief.section) || !allowedRoster(room.memberIds)) {
          return json(res, 403, { error: "you can only manage rooms you belong to in your own department, whose members you can all reach; no bot needs adding to get work, since coordinate_bots reaches bots outside the room directly" });
        }
        const { action, memberIds, name, bulletin } = parsed.data;
        const patch: Record<string, unknown> = {};
        if (action === "rename") {
          if (name === undefined) return json(res, 400, { error: "rename requires a name" });
          patch.name = redactSecretsInText(name);
        } else if (action === "set_bulletin") {
          if (bulletin === undefined) return json(res, 400, { error: "set_bulletin requires bulletin text; use an empty string to clear it" });
          patch.bulletin = redactSecretsInText(bulletin);
        } else {
          if (!memberIds || memberIds.some((id) => !allowedIds.has(id))) {
            return json(res, 403, { error: "memberIds must name only yourself or active bots you can reach (list_bots)" });
          }
          const next = action === "add_members" ? [...new Set([...room.memberIds, ...memberIds])]
            : action === "remove_members" ? room.memberIds.filter((id) => !memberIds.includes(id)) : memberIds;
          if (!allowedRoster(next)) return json(res, 403, { error: "keep yourself in the room; only the user can remove its managing Chief" });
          patch.memberIds = next;
        }
        const updated = updateChannel(room.id, patch);
        return json(res, 200, { ok: true, memberIds: updated.memberIds, memberCount: updated.memberIds.length, message: `Updated room “${updated.name}”.` });
      }
      return PASS;
    };
}
