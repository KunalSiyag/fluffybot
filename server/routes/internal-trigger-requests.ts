import type { createAppTriggerHost, InternalTriggerContext } from "../app-trigger-host.ts";
import type { createCloudRoutineAuthors } from "../cloud-lending.ts";
import { ownerSpokeOnly } from "../cloud-routine-level.ts";
import { CLOUD_OUTSIDE_KEY } from "../cloud-sharing.ts";
import { appendDecision } from "../decision-log.ts";
import type { readBody } from "../harness/http.ts";
import type { RoutineRequestService } from "../routine-requests.ts";
import type { RoutineManager, RoutineRun } from "../routines.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import { parseTriggerRequest, triggerTarget } from "../trigger-tools.ts";
import { addressFor } from "../webhook-address.ts";
import { WebhookRequestError, type WebhookRequestService } from "../webhook-requests.ts";
import type { WebhookManager } from "../webhooks.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface InternalTriggerRequestDeps<C> {
  dataDir: string;
  /** The Cloud home's configuration when set; null elsewhere. */
  cloudHome: unknown;
  cloudOwnerKey: string | null;
  cloudNobodyKey: string;
  store: Pick<Store, "bot" | "messagesFor" | "patchMessage">;
  routines(): RoutineManager | null;
  appTriggers: Pick<ReturnType<typeof createAppTriggerHost>, "isApp" | "submit">;
  webhookRequests: Pick<WebhookRequestService, "submit">;
  routineRequests: Pick<RoutineRequestService, "submit">;
  webhooks: Pick<WebhookManager, "currentSecret">;
  webhookIngressStatus(): { baseUrl: string };
  cloudRoutineAuthors: ReturnType<typeof createCloudRoutineAuthors> | null;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  proposalPersistence(botId: string, threadId: string, opensCard?: boolean): { ok: true } | { ok: false; status: number; error: string };
  internalCapabilityIsActive(capability: C): boolean;
  cloudGuestDriven(threadId: string): boolean;
  outsideDrivenThread(threadId: string): boolean;
  cloudOwnerOnlyThread(threadId: string): boolean;
  cloudRoutineIsOwners(routineId: string | undefined): boolean;
  cloudRoutineRunIsOwners(run: RoutineRun | null | undefined, botId: string, threadId: string): boolean;
  cloudOwnerApplied(action: string, routineId: string | undefined, wasOwners: boolean): void;
  activeRoutineRunForThread(threadId: string): RoutineRun | null;
  cloudThreadStarters(threadId: string): (string | undefined)[];
  cloudProvenOwnerPerson(person: string | undefined): boolean;
  cloudCardAnswerer(card: { requestId?: string; answeredBy?: { kind: string; person?: string } }): string | undefined;
}

export interface InternalTriggerRequestCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  triggerContext: InternalTriggerContext;
}

/** create_trigger and manage_trigger: a schedule, an app trigger or a webhook, proposed or applied for the bot or one it manages. */
export function createInternalTriggerRequestRoutes<C extends { threadId: string }>(deps: InternalTriggerRequestDeps<C>) {
  const {
    dataDir: DATA_DIR, cloudHome: CLOUD_HOME, cloudOwnerKey: CLOUD_OWNER_KEY, cloudNobodyKey: CLOUD_NOBODY_KEY, store, appTriggers, webhookRequests,
    routineRequests, webhooks, webhookIngressStatus, cloudRoutineAuthors, connectorThread, proposalPersistence, internalCapabilityIsActive, cloudGuestDriven,
    outsideDrivenThread, cloudOwnerOnlyThread, cloudRoutineIsOwners, cloudRoutineRunIsOwners, cloudOwnerApplied, activeRoutineRunForThread,
    cloudThreadStarters, cloudProvenOwnerPerson, cloudCardAnswerer,
  } = deps;
  return ({ internalCapability, internalSender, readInternalBody, triggerContext }: InternalTriggerRequestCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      const routines = deps.routines();
      if (method === "POST" && path === "/api/internal/trigger-requests") {
        const from = internalSender;
        const fromThreadId = internalCapability.threadId;
        const owner = connectorThread(from.id, fromThreadId);
        if (!owner) return json(res, 403, { error: "source conversation does not belong to sender" });
        const request = parseTriggerRequest(await readInternalBody(), (id) => routines!.listRoutines().some((routine) => routine.id === id) ? "schedule" : appTriggers.isApp(id) ? "app" : "webhook");
        if (!request.ok) return json(res, 400, { error: request.error });
        const target = triggerTarget(from, request.forBotId, (id) => store.bot(id));
        if ("error" in target) return json(res, target.status, { error: target.error });
        const forBot = target.forBot;
        const persistence = proposalPersistence(from.id, fromThreadId, false);
        if (!persistence.ok) {
          return json(res, persistence.status, { error: persistence.error });
        }
        const sender = owner.group ? { botId: from.id, name: from.name, color: from.color } : undefined;
        if (request.kind === "app") return appTriggers.submit(res, json, { ...triggerContext, operation: request.operation, forBot, sender });
        if (request.kind === "webhook") {
          // Its calls start the owner's bot: a turn the Cloud's owner did not drive cannot add or change one.
          if (cloudGuestDriven(fromThreadId)) return json(res, 403, { error: "Only the Cloud's owner can set up or change webhook triggers. Tell the person to ask from their own conversation." });
          let applied: ReturnType<WebhookRequestService["submit"]>;
          try {
            applied = webhookRequests.submit({ botId: from.id, threadId: fromThreadId, operation: { ...request.operation, forBot }, from: sender, canCommit: () => internalCapabilityIsActive(internalCapability) });
          } catch (error) {
            return json(res, error instanceof WebhookRequestError ? error.status : (error as { status?: number }).status ?? 400, { error: error instanceof Error ? error.message : String(error) });
          }
          appendDecision(DATA_DIR, { threadId: fromThreadId, requestId: applied.requestId, botId: from.id, botName: from.name,
            tool: applied.action === "create" ? "create_trigger" : "manage_trigger", summary: applied.summary, decision: "auto-approved", source: "routine" });
          const hookOwner = store.bot(forBot?.botId ?? from.id);
          return json(res, 201, { ...applied, ...(applied.action === "create" && hookOwner ? addressFor({ from, owner: hookOwner, guestDriven: false, outsideDriven: outsideDrivenThread(fromThreadId) }, webhooks, applied.resultId, webhookIngressStatus().baseUrl) : {}) });
        }
        const proposedInput = { ...request.proposal, forBot };
        const wasOwners = proposedInput.action !== "create" && typeof proposedInput.routineId === "string" ? cloudRoutineIsOwners(proposedInput.routineId) : false;
        const run = activeRoutineRunForThread(fromThreadId);
        const outside = Boolean(CLOUD_HOME) && outsideDrivenThread(fromThreadId);
        const ownersTurn = !outside && (cloudOwnerOnlyThread(fromThreadId) || cloudRoutineRunIsOwners(run, from.id, fromThreadId));
        const ownersLevel = !outside && CLOUD_HOME && !cloudGuestDriven(fromThreadId) && (proposedInput.action === "create" ||
          cloudRoutineAuthors?.writer(String(proposedInput.routineId)) === CLOUD_OWNER_KEY) && (run?.threadId === fromThreadId || ownerSpokeOnly(store.messagesFor(fromThreadId), cloudThreadStarters(fromThreadId), cloudProvenOwnerPerson, cloudCardAnswerer));
        const proposed = await routineRequests.submit({
          botId: from.id,
          threadId: fromThreadId,
          proposal: proposedInput,
          from: sender,
          canCommit: () => internalCapabilityIsActive(internalCapability),
        });
        const proposedCard = store.messagesFor(fromThreadId).find((message) => message.id === proposed.messageId)?.card;
          // Applied at once: in the owner's proven conversation the routine is theirs; elsewhere it runs at that conversation's level (ownersLevel: only the owner spoke, whatever bots posted).
        const applied = CLOUD_HOME && proposed.state === "applied" && "result" in proposed ? proposed.result : undefined;
        if (applied?.resultId && ownersTurn) cloudOwnerApplied(applied.action, applied.resultId, wasOwners);
        else if (applied?.resultId && (applied.action === "create" || applied.action === "update")) {
          cloudRoutineAuthors?.forget(applied.resultId);
          cloudRoutineAuthors?.wrote(applied.resultId, outside ? CLOUD_OUTSIDE_KEY : ownersLevel ? CLOUD_OWNER_KEY! : CLOUD_NOBODY_KEY);
        }
        if (applied && wasOwners && proposedCard?.autoApplied && proposedCard.routineRequest?.undo) {
          store.patchMessage(fromThreadId, proposed.messageId, { card: { ...proposedCard,
            routineRequest: { ...proposedCard.routineRequest, undo: { ...proposedCard.routineRequest.undo, ownersBefore: true } } } });
        }
        appendDecision(DATA_DIR, {
          threadId: fromThreadId,
          requestId: proposed.requestId,
          botId: from.id,
          botName: from.name,
          tool: proposedCard?.tool,
            // Audit what the human was shown, not the shorter tool response the model got.
          summary: proposedCard?.subtitle ?? proposed.summary,
          decision: "auto-approved",
          source: proposed.appliedBy ?? "routine",
        });
        return json(res, 201, proposed);
      }
      return PASS;
    };
}
