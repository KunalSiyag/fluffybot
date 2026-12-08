import { z } from "zod";
import type { CardAnswerer } from "../../shared/wire.ts";
import type { Handoffs } from "../delta-context.ts";
import { assertRequestTarget, requestConflict } from "../guarded-requests.ts";
import type { LiveTurns } from "../live-turns.ts";
import type { PersonStops } from "../person-stops.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { BotRecord, Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BotRequestRouteDeps {
  /** The Cloud home's configuration when set; null elsewhere. */
  cloudHome: unknown;
  store: Pick<Store, "messagesFor" | "patchMessage">;
  requestedTaskBot(botId: string, rawThreadId: unknown): BotRecord;
  cloudCardRefusal(auth: RequestAuth & { kind: "session" }): string | null;
  cardAnswererFor(auth: RequestAuth): CardAnswerer;
  guardedRequestSnapshot(botId: string, threadId: string, sendId: string): {
    messageId: string; activeLeafId: string | null; phase: string; activeTurnId: string | null; executionId: string | null; messages: unknown[];
  };
  directRequestOwners: Pick<Map<string, { messageId?: string; stopped?: boolean }>, "get">;
  handoffs: Pick<Handoffs, "stoppedByPerson">;
  personStops: Pick<PersonStops, "stop">;
  liveTurns: Pick<LiveTurns, "running">;
  directTurnDispatchClaims: Pick<Map<string, unknown>, "has">;
  interruptDirectThread(botId: string, threadId: string, cause?: string): Promise<void>;
}

/** A card the person answers or dismisses, and a guarded request's snapshot and stop. */
export function createBotRequestRoutes(deps: BotRequestRouteDeps): RouteHandler {
  const {
    cloudHome: CLOUD_HOME, store, requestedTaskBot, cloudCardRefusal, cardAnswererFor, guardedRequestSnapshot, directRequestOwners, handoffs, personStops,
    liveTurns, directTurnDispatchClaims, interruptDirectThread,
  } = deps;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    let m: RegExpMatchArray | null = null;
    m = path.match(/^\/api\/bots\/([\w-]+)\/cards\/([\w-]+)$/);
    if (m && method === "PATCH") {
      const body = await readBody(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json(res, 400, { error: "body must be a JSON object" });
      }
      const bot = requestedTaskBot(m[1], body.threadId);
      const existing = store.messagesFor(bot.threadId).find((msg) => msg.id === m![2]);
      if (!existing?.card) return json(res, 404, { error: "no such card" });
      if (existing.card.requestId) {
        return json(res, 409, { error: "request cards must be answered through the approval endpoint" });
      }
      const cloudRefusal = CLOUD_HOME && body.answered !== undefined && auth.kind === "session" ? cloudCardRefusal(auth) : null;
      if (cloudRefusal) return json(res, 403, { error: cloudRefusal });
      if (Object.keys(body).some((key) => key !== "answered" && key !== "dismissed" && key !== "threadId")) {
        return json(res, 400, { error: "only answered and dismissed may be changed" });
      }
      if (body.answered !== undefined && typeof body.answered !== "string") {
        return json(res, 400, { error: "answered must be a string" });
      }
      if (body.dismissed !== undefined && typeof body.dismissed !== "boolean") {
        return json(res, 400, { error: "dismissed must be true or false" });
      }
      const patched = store.patchMessage(bot.threadId, m[2], {
        card: {
          ...existing.card,
          ...(body.answered !== undefined ? { answered: body.answered } : {}),
          ...(body.dismissed !== undefined ? { dismissed: body.dismissed } : {}),
          ...(body.answered !== undefined ? { answeredBy: cardAnswererFor(auth) } : {}),
        },
      });
      return json(res, 200, { message: patched });
    }
    m = path.match(/^\/api\/bots\/([\w-]+)\/requests\/([A-Za-z0-9_-]{16,80})(\/interrupt)?$/);
    if (m && ((method === "GET" && !m[3]) || (method === "POST" && m[3]))) {
      const body = method === "GET" ? { threadId: url.searchParams.get("threadId") } : await readBody(req);
      const id = z.string().regex(/^[\w-]+$/);
      const parsed = (method === "GET" ? z.object({ threadId: id }).strict() : z.object({
        threadId: id, messageId: id, expectedActiveLeafId: id.nullable(),
        expectedTurnId: z.string().min(1).max(200).nullable(), expectedExecutionId: id.nullable(),
      }).strict()).safeParse(body);
      if (!parsed.success) return json(res, 400, { error: "A pinned thread and exact request snapshot are required" });
      const threadId = parsed.data.threadId;
      const snapshot = guardedRequestSnapshot(m[1], threadId, m[2]);
      res.setHeader("cache-control", "private, no-store");
      if (method === "GET") return json(res, 200, snapshot);
      assertRequestTarget(snapshot, body);
      const owner = directRequestOwners.get(threadId);
      if (snapshot.phase === "untracked" || !owner || owner.messageId !== snapshot.messageId) {
        return json(res, 409, { error: "This continuation cannot be safely stopped from this interface", code: "guarded_request_untracked" });
      }
      if (snapshot.phase === "settled") throw requestConflict("This request has already settled");
      // No await between comparing the exact lease and revoking it.
      owner.stopped = true;
      handoffs.stoppedByPerson(threadId); personStops.stop(threadId, liveTurns.running(threadId), directTurnDispatchClaims.has(threadId));
      await interruptDirectThread(m[1], threadId);
      return json(res, 200, { ok: true, outcome: "stopped" });
    }
    return PASS;
  };
}
