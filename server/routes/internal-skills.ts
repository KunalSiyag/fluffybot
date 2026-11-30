import { roomSkillsRefusal } from "../agents-turn.ts";
import { skillAuthoringEnabled, type AppConfig } from "../config.ts";
import { appendDecision } from "../decision-log.ts";
import type { DirectApply } from "../direct-apply.ts";
import type { SkillsLibraryHost } from "../host/skills-library.ts";
import { learnSource } from "../skill-learn.ts";
import { parseSkillManageReferences } from "../skill-request-card.ts";
import { listStagedSkillWrites, rejectStagedSkillWrite, stageSkillWrite, type applySkillWriteWithReceipt } from "../skills.ts";
import type { BotRecord, Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

type StagedSkill = Exclude<ReturnType<typeof stageSkillWrite>, { error: string }>;

export interface InternalSkillsDeps {
  cfg: AppConfig;
  dataDir: string;
  store: Pick<Store, "groupByThread">;
  skillsHost: Pick<SkillsLibraryHost, "harnessListing" | "editable" | "harnessUpdate">;
  connectorThread(botId: string, threadId: string): unknown;
  listBotSkills(bot: BotRecord): Parameters<SkillsLibraryHost["harnessListing"]>[1];
  stagedSkillListing(staged: ReturnType<typeof listStagedSkillWrites>[number]): unknown;
  appliesDirectly(botId: string, threadId: string): DirectApply | null;
  skillProposalPersistence(botId: string, threadId: string, opensCard?: boolean): { ok: true } | { ok: false; status: number; error: string };
  applyOwnStagedSkill(from: BotRecord, threadId: string, staged: StagedSkill, direct: DirectApply): ReturnType<typeof applySkillWriteWithReceipt> & { shared?: string; shareError?: string };
  appendSkillRequestCard(args: { botId: string; threadId: string; staged: StagedSkill }): { requestId: string; summary: string };
}

export interface InternalSkillsCaller {
  internalCapability: { threadId: string; skillAuthoring: boolean; roomHandoffId?: string | null };
  internalSender: BotRecord;
  readInternalBody(): Promise<Record<string, unknown>>;
}

/** skill_manage: a bot lists its skills and stages a new or changed SKILL.md, applied at once under Full access or
 * through an approval card. */
export function createInternalSkillsRoutes(deps: InternalSkillsDeps): (caller: InternalSkillsCaller) => RouteHandler {
  const {
    cfg, dataDir: DATA_DIR, store, skillsHost, connectorThread, listBotSkills, stagedSkillListing, appliesDirectly, skillProposalPersistence,
    applyOwnStagedSkill, appendSkillRequestCard,
  } = deps;
  return ({ internalCapability, internalSender, readInternalBody }) =>
    async ({ res, path, method, json }) => {
      if (method === "GET" && path === "/api/internal/skills") {
        if (!skillAuthoringEnabled(cfg)) return json(res, 403, { error: "skill authoring is not enabled in Settings" });
        if (!internalCapability.skillAuthoring) return json(res, 403, { error: store.groupByThread(internalCapability.threadId) ? roomSkillsRefusal(Boolean(internalCapability.roomHandoffId)) : "skill authoring is not enabled for this turn" });
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        if (!connectorThread(from.id, fromThreadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        return json(res, 200, {
          skills: skillsHost.harnessListing(from.id, listBotSkills(from)),
          staged: listStagedSkillWrites(from.id).map(stagedSkillListing),
        });
      }
      if (method === "POST" && path === "/api/internal/skills/stage") {
        if (!skillAuthoringEnabled(cfg)) return json(res, 403, { error: "skill authoring is not enabled in Settings" });
        if (!internalCapability.skillAuthoring) return json(res, 403, { error: store.groupByThread(internalCapability.threadId) ? roomSkillsRefusal(Boolean(internalCapability.roomHandoffId)) : "skill authoring is not enabled for this turn" });
        const body = await readInternalBody();
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        if (!connectorThread(from.id, fromThreadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const direct = appliesDirectly(from.id, fromThreadId);
        const persistence = skillProposalPersistence(from.id, fromThreadId, !direct);
        if (!persistence.ok) return json(res, persistence.status, { error: persistence.error });
        const action = body.action === "create" || body.action === "update" ? body.action : "";
        if (!action) return json(res, 400, { error: 'action must be "create" or "update"' });
        const skillMd = typeof body.skill_md === "string" ? body.skill_md : "";
        if (!skillMd.trim()) {
          return json(res, 400, { error: 'skill_manage needs skill_md: the full SKILL.md including YAML frontmatter, for example ---\\nname: file-expense\\ndescription: Files an expense in the company portal.\\n---\\n\\n# File expense\\n' });
        }
        const source = typeof body.source === "string" ? body.source.trim() : "";
        if (!source) return json(res, 400, { error: 'source must be a URL, folder, or "conversation"' });
        const targetName = typeof body.skill_name === "string" ? body.skill_name.trim() : "";
        if (action === "update" && !targetName) {
          return json(res, 400, { error: "skill_name is required when action is update" });
        }
        const references = parseSkillManageReferences(body.references);
        if ("error" in references) return json(res, 400, references);
        if (action === "update" && skillsHost.editable(from.id, targetName)) return references.length ? json(res, 400, { error: "A skill shared through the team library cannot keep reference files yet; put that guidance in SKILL.md." }) : json(res, ...skillsHost.harnessUpdate(from, fromThreadId, targetName, skillMd, body.gist, body.base_revision, direct));
        const staged = stageSkillWrite(from.id, {
          action,
          targetName: targetName || undefined,
          files: [{ path: "SKILL.md", content: skillMd }, ...references],
          gist: typeof body.gist === "string" ? body.gist : undefined,
          source: learnSource(source),
        });
        if ("error" in staged) return json(res, 422, { error: staged.error });
        if (direct) {
          const applied = applyOwnStagedSkill(from, fromThreadId, staged, direct);
          if ("error" in applied) return json(res, 422, { state: "failed", error: applied.error });
          return json(res, 201, { state: "applied", stagedId: staged.id, name: staged.name, action: staged.action,
            gist: staged.gist, warnings: staged.warnings, ...applied, summary: `Skill ${staged.name} ${staged.action === "create" ? "enabled" : "updated"}.` });
        }
        let card: ReturnType<typeof appendSkillRequestCard>;
        try {
          card = appendSkillRequestCard({ botId: from.id, threadId: fromThreadId, staged });
        } catch (error) {
          rejectStagedSkillWrite(from.id, staged.id);
          throw error;
        }
        appendDecision(DATA_DIR, {
          threadId: fromThreadId,
          requestId: card.requestId,
          botId: from.id,
          botName: from.name,
          tool: "stage_skill",
          summary: card.summary,
          decision: "card-shown",
          source: "skill",
        });
        return json(res, 201, {
          state: "pending",
          stagedId: staged.id,
          name: staged.name,
          action: staged.action,
          gist: staged.gist,
          warnings: staged.warnings,
          summary: card.summary,
        });
      }
      return PASS;
    };
}
