import { jsonInit, responseError } from "./api";
import type { TeamComputerInfo } from "./map/team-layout";
import type { TeamMapSnapshot } from "./team-map.generated";
import type { Session } from "./types";

async function read<T>(session: Session, path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${session.origin}${path}`, { ...jsonInit(session.token), ...(signal ? { signal } : {}) });
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

export async function loadTeamMap(session: Session, signal?: AbortSignal): Promise<TeamMapSnapshot> {
  const snapshot = await read<Partial<TeamMapSnapshot>>(session, "/api/team-map", signal);
  return { collaborations: snapshot.collaborations ?? [], queued: snapshot.queued ?? [], running: snapshot.running ?? [] };
}

export async function loadTeamComputers(session: Session, signal?: AbortSignal): Promise<TeamComputerInfo[]> {
  const payload = await read<{ computers?: TeamComputerInfo[] }>(session, "/api/team-computers", signal);
  return payload.computers ?? [];
}
