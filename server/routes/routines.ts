import { routineRunVisible, routineVisible, type VisibleSet } from "../bot-visibility.ts";
import type { CalendarCall, CalendarCallManager } from "../calendar-calls.ts";
import type { createCloudRoutineAuthors } from "../cloud-lending.ts";
import type { Phones } from "../host/phones.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { routineRunsFor } from "../routine-run-window.ts";
import type { RoutineManager } from "../routines.ts";
import type { GroupRecord, Store } from "../store.ts";
import type { WireGroup } from "../../shared/wire.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface RoutineRouteDeps {
  routines(): RoutineManager | null;
  calendarCalls(): CalendarCallManager | null;
  store: Pick<Store, "messagesFor">;
  /** The same filter the request gate applies to this caller. */
  visibleFor(auth: RequestAuth): VisibleSet;
  hiddenRoutineTarget(body: unknown, visible: VisibleSet): string | null;
  cloudThreadRefusal(auth: RequestAuth, threadId: string): string | null;
  actorKey(auth: RequestAuth & { kind: "session" }): string;
  withRoutineWriter<T>(writer: string, work: () => T): T;
  cloudOwnerSession(auth: RequestAuth): boolean;
  cloudOwnerPerson(person: string | undefined): boolean;
  cloudRoutineAuthors: ReturnType<typeof createCloudRoutineAuthors> | null;
  phones: Pick<Phones, "routineAuthors" | "routineEdited">;
  ownerStartedRoutineRuns: Pick<Set<string>, "add">;
  moveFreeze: { frozen(): boolean };
  /** Truthy on a Cloud home. */
  cloudHome: unknown;
  cloudOwnerKey: string | null;
  cloudNobodyKey: string;
  calendarAudienceConflict(body: unknown): string | null;
  ensureCalendarCallRoom(call: CalendarCall): GroupRecord;
  publicGroupState(record: GroupRecord): WireGroup;
  personRooms: { groupForAuth(auth: RequestAuth, group: WireGroup): WireGroup };
}

export function createRoutineRoutes(deps: RoutineRouteDeps): RouteHandler {
  const {
    store, visibleFor, hiddenRoutineTarget, cloudThreadRefusal, actorKey, withRoutineWriter, cloudOwnerSession, cloudOwnerPerson,
    cloudRoutineAuthors, phones, ownerStartedRoutineRuns, moveFreeze, cloudHome: CLOUD_HOME, cloudOwnerKey: CLOUD_OWNER_KEY,
    cloudNobodyKey: CLOUD_NOBODY_KEY, calendarAudienceConflict, ensureCalendarCallRoom, publicGroupState, personRooms,
  } = deps;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/routine") && !path.startsWith("/api/calendar-calls")) return PASS;
    const routines = deps.routines(), calendarCalls = deps.calendarCalls();
    const visible = visibleFor(auth);

    if (path === "/api/routines" && method === "GET") {
      return json(res, 200, {
        routines: routines!.listRoutines().filter((routine) => routineVisible(routine, visible)),
        runs: routineRunsFor((from, to) => routines!.listRuns(from, to), url.searchParams).filter((run) => routineRunVisible(run, visible)),
      });
    }
    const routineResultsRefusal = (body: unknown): string | null =>
      body && typeof body === "object" && typeof (body as { resultsThreadId?: unknown }).resultsThreadId === "string"
        ? cloudThreadRefusal(auth, (body as { resultsThreadId: string }).resultsThreadId) : null;
    if (path === "/api/routines" && method === "POST") {
      const body = await readBody(req);
      const hidden = hiddenRoutineTarget(body, visible);
      if (hidden) return json(res, 404, { error: hidden });
      const notYours = routineResultsRefusal(body);
      if (notYours) return json(res, 403, { error: notYours });
      const writer = auth.kind === "session" ? actorKey(auth) : CLOUD_NOBODY_KEY;
      const routine = withRoutineWriter(writer, () => routines!.create(body));
      if (cloudRoutineAuthors && cloudOwnerSession(auth)) cloudRoutineAuthors.record(routine.id, routine);
      cloudRoutineAuthors?.wrote(routine.id, writer);
      if (ownerOrAdmin(auth)) phones.routineAuthors?.record(routine.id, routine);
      return json(res, 201, { routine });
    }
    if (path === "/api/routines/wake" && method === "GET") {
      return json(res, 200, moveFreeze.frozen() ? { hold: false } : routines!.wakeHold());
    }
    let routineMatch = path.match(/^\/api\/routines\/([\w-]+)\/run$/);
    if (routineMatch && method === "POST") {
      const run = routines!.runNow(routineMatch[1]);
      if (run && (CLOUD_HOME ? cloudOwnerSession(auth) : ownerOrAdmin(auth))) ownerStartedRoutineRuns.add(run.id);
      return run ? json(res, 201, { run }) : json(res, 404, { error: "no such routine" });
    }
    routineMatch = path.match(/^\/api\/routines\/([\w-]+)$/);
    if (routineMatch && method === "PATCH") {
      const body = await readBody(req);
      const hidden = hiddenRoutineTarget(body, visible);
      if (hidden) return json(res, 404, { error: hidden });
      const notYours = routineResultsRefusal(body);
      if (notYours) return json(res, 403, { error: notYours });
      const authors = cloudRoutineAuthors ?? phones.routineAuthors;
      const before = authors ? routines!.listRoutines().find((candidate) => candidate.id === routineMatch![1]) : undefined;
      const wasOwners = Boolean(before && authors?.authored(before.id, before));
      const previous = cloudRoutineAuthors?.writer(routineMatch[1]);
      // A fingerprint that no longer matches means someone else changed what the routine runs; only the owner rewriting its instructions renews it.
      const ownerWriterOnly = CLOUD_OWNER_KEY !== null && previous === CLOUD_OWNER_KEY && !cloudRoutineAuthors?.recorded(routineMatch[1]);
      const ownerAuthors = cloudOwnerSession(auth) && (wasOwners || ownerWriterOnly ||
        (body && typeof body === "object" && "prompt" in body));
      const writer = ownerAuthors && CLOUD_OWNER_KEY ? CLOUD_OWNER_KEY
        : auth.kind === "session" && !cloudOwnerSession(auth) ? actorKey(auth)
          : previous && !cloudOwnerPerson(previous) ? previous : CLOUD_NOBODY_KEY;
      const routine = withRoutineWriter(writer, () => routines!.update(routineMatch![1], body));
      // Anyone else's edit, of any field, makes the routine no longer the owner's until the owner rewrites it; off a Cloud home the same for the desktop owner's phones.
      if (routine) phones.routineEdited(auth, routine, wasOwners || Boolean(body && typeof body === "object" && "prompt" in body));
      if (routine && cloudRoutineAuthors) {
        if (!cloudOwnerSession(auth)) cloudRoutineAuthors.forget(routine.id);
        else if (ownerAuthors) cloudRoutineAuthors.record(routine.id, routine);
        cloudRoutineAuthors.wrote(routine.id, writer);
      }
      return routine ? json(res, 200, { routine }) : json(res, 404, { error: "no such routine" });
    }
    if (routineMatch && method === "DELETE") {
      const removed = routines!.remove(routineMatch[1]);
      if (removed) (cloudRoutineAuthors ?? phones.routineAuthors)?.remove(routineMatch[1]);
      return removed ? json(res, 200, { ok: true }) : json(res, 404, { error: "no such routine" });
    }
    if (path === "/api/routine-runs/seen-all" && method === "POST") {
      return json(res, 200, { runs: routines!.markAllSeen((run) => routineVisible(run, visible)) });
    }
    const runMatch = path.match(/^\/api\/routine-runs\/([\w-]+)\/(cancel|seen)$/);
    if (runMatch && method === "POST") {
      const run = runMatch[2] === "cancel"
        ? await routines!.cancelRun(runMatch[1])
        : routines!.markSeen(runMatch[1]);
      return run ? json(res, 200, { run }) : json(res, 404, { error: "no such active run" });
    }

    if (path === "/api/calendar-calls" && method === "GET") {
      return json(res, 200, { calls: calendarCalls!.list() });
    }
    if (path === "/api/calendar-calls" && method === "POST") {
      try {
        const body = await readBody(req);
        const conflict = calendarAudienceConflict(body);
        if (conflict) return json(res, 400, { error: conflict });
        return json(res, 201, { call: calendarCalls!.create(body) });
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { status: 400 });
      }
    }
    const calendarCallRoomMatch = path.match(/^\/api\/calendar-calls\/([\w-]+)\/room$/);
    if (calendarCallRoomMatch && method === "POST") {
      const call = calendarCalls!.get(calendarCallRoomMatch[1]);
      if (!call) return json(res, 404, { error: "no such scheduled call" });
      if (call.botIds.length < 2) {
        return json(res, 400, { error: "single-bot events open that bot's chat directly" });
      }
      const group = ensureCalendarCallRoom(call);
      return json(res, 200, { group: { ...personRooms.groupForAuth(auth, publicGroupState(group)), messages: store.messagesFor(group.threadId) } });
    }
    const calendarCallMatch = path.match(/^\/api\/calendar-calls\/([\w-]+)$/);
    if (calendarCallMatch && method === "PATCH") {
      if (!calendarCalls!.get(calendarCallMatch[1])) return json(res, 404, { error: "no such scheduled call" });
      try {
        const body = await readBody(req);
        const conflict = calendarAudienceConflict(body);
        if (conflict) return json(res, 400, { error: conflict });
        return json(res, 200, { call: calendarCalls!.update(calendarCallMatch[1], body) });
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { status: 400 });
      }
    }
    if (calendarCallMatch && method === "DELETE") {
      return calendarCalls!.remove(calendarCallMatch[1])
        ? json(res, 200, { ok: true })
        : json(res, 404, { error: "no such scheduled call" });
    }
    return PASS;
  };
}
