import type { CloudTeamHost } from "../host/cloud-team-host.ts";
import { environmentDescriptor } from "../environment.ts";
import type { createOwnHome } from "../own-home.ts";
import type { Reactor } from "../reactions.ts";
import { clearSessionCookie, requestOrigin, type RequestAuth } from "../request-auth.ts";
import { formatPairingCode, type Scope, type SessionRegistry } from "../sessions.ts";
import type { ThreadStarters } from "../thread-starters.ts";
import { phonePairingLink } from "../../shared/pairing-link.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface SessionRouteDeps {
  sessions: Pick<SessionRegistry, "issueStreamTicket" | "revoke" | "isLive" | "openPairing" | "openPairings" | "cancelPairing" | "list">;
  environmentId: string;
  /** Truthy on a hosted workspace. */
  hostedWorkspace: unknown;
  /** Truthy on a Cloud home. */
  cloudHome: unknown;
  cloudPersonal: boolean;
  desktopManaged: boolean;
  teamLabel: { label?: string };
  sessionCookie: string;
  ownHome: Pick<ReturnType<typeof createOwnHome>, "owner">;
  teamHost: Pick<CloudTeamHost, "sessionInfo">;
  threadStarters: Pick<ThreadStarters, "threadsOf">;
  cloudOwnerSession(auth: RequestAuth): boolean;
  actorKey(auth: RequestAuth & { kind: "session" }): string;
  reactorFor(auth: RequestAuth): Reactor;
  publicUrl(): string | null;
}

/** Who the caller is, stream tickets, signing out, pairing codes for new devices, and the list of signed-in sessions. */
export function createSessionRoutes(deps: SessionRouteDeps): (perRequest: { setSessionCookie(value: string): void }) => RouteHandler {
  const {
    sessions, environmentId: ENVIRONMENT_ID, hostedWorkspace: HOSTED_WORKSPACE, cloudHome: CLOUD_HOME, cloudPersonal: CLOUD_PERSONAL,
    desktopManaged: DESKTOP_MANAGED, teamLabel: TEAM_LABEL, sessionCookie: SESSION_COOKIE, ownHome, teamHost, threadStarters,
    cloudOwnerSession, actorKey, reactorFor, publicUrl,
  } = deps;
  return ({ setSessionCookie }) => async ({ req, res, path, method, auth, json, readBody }) => {
    let m: RegExpMatchArray | null = null;
    if (method === "GET" && path === "/api/auth/session") {
      return json(
        res,
        200,
        auth.kind === "loopback"
          ? { kind: "loopback", scopes: auth.scopes, environmentId: ENVIRONMENT_ID, ...(auth.trust ? { trust: auth.trust } : {}) }
          : {
              kind: "session",
              id: auth.session.id,
              label: auth.session.label,
              scopes: auth.scopes,
              expiresAt: auth.session.expiresAt,
              via: auth.via,
              environmentId: ENVIRONMENT_ID,
              ...(auth.session.email ? { email: auth.session.email } : {}),
              ...(auth.session.owner ? { owner: auth.session.owner } : {}),
              ...(HOSTED_WORKSPACE ? { hosted: true } : {}),
              ...(CLOUD_HOME ? { cloudHome: true } : {}), ...(ownHome.owner(auth) ? { own: true } : {}), ...(teamHost.sessionInfo(auth.session) ? { team: teamHost.sessionInfo(auth.session), openedThreads: threadStarters.threadsOf(actorKey(auth), 2_000) } : {}),
              ...(CLOUD_PERSONAL && !cloudOwnerSession(auth) ? { cloudGuest: true, openedThreads: threadStarters.threadsOf(actorKey(auth), 2_000) } : {}),
              ...(reactorFor(auth).by !== "user" ? { reactor: reactorFor(auth).by } : {}),
            },
      );
    }
    if (method === "POST" && path === "/api/auth/stream-ticket") {
      if (auth.kind === "loopback") return json(res, 200, { ticket: null, reason: "loopback needs no ticket" });
      return json(res, 200, sessions.issueStreamTicket(auth.session.id));
    }
    if (method === "POST" && path === "/api/auth/logout") {
      if (auth.kind === "session") sessions.revoke(auth.session.id);
      setSessionCookie(clearSessionCookie(SESSION_COOKIE));
      return json(res, 200, { ok: true });
    }
    if (method === "POST" && path === "/api/auth/pairing") {
      const body = await readBody(req);
      // A session revoked while a slow client sends the body must not mint a replacement session.
      if (auth.kind === "session" && !sessions.isLive(auth.session.id)) {
        return json(res, 401, { error: "Your session ended. Sign in again before creating a pairing code." });
      }
      const requested: unknown = body?.scopes;
      const scopes = Array.isArray(requested) ? requested.filter((v): v is Scope => v === "admin" || v === "client") : undefined;
      let opened: ReturnType<typeof sessions.openPairing>;
      try {
        opened = sessions.openPairing({ label: typeof body?.label === "string" ? body.label : undefined, scopes });
      } catch (error) {
        if ((error as { code?: unknown }).code === "cloud_personal") return json(res, 403, { error: (error as Error).message, code: "cloud_personal" });
        throw error;
      }
      const origin = requestOrigin(req);
      const base = publicUrl() ?? (auth.kind === "session" && origin ? origin : null);
      const code = formatPairingCode(opened.code);
      // `inviteUrl` is the custom scheme the native companion scanners accept; they cannot take a typed code.
      const serverName = environmentDescriptor({ environmentId: ENVIRONMENT_ID, ...TEAM_LABEL, desktopManaged: DESKTOP_MANAGED }).label;
      const invite = base ? phonePairingLink({ address: base, token: opened.credential, name: serverName }) : null;
      return json(res, 200, {
        id: opened.id,
        code,
        credential: opened.credential,
        expiresAt: opened.expiresAt,
        url: base ? `${base}/pair#code=${code}` : null,
        inviteUrl: invite,
        serverName,
        hint: base
          ? null
          : "this server has no public address to put in a link: set FLUFFYBOT_PUBLIC_URL, or open /pair on the address you use and type the code",
      });
    }
    if (method === "GET" && path === "/api/auth/pairing") return json(res, 200, { pairings: sessions.openPairings(), publicUrl: publicUrl() });
    m = path.match(/^\/api\/auth\/pairing\/([\w-]+)$/);
    if (m && method === "DELETE") {
      const cancelled = sessions.cancelPairing(m[1]);
      return json(res, cancelled ? 200 : 404, cancelled ? { ok: true } : { error: "no such pairing code" });
    }
    if (method === "GET" && path === "/api/auth/sessions") {
      return json(res, 200, { sessions: sessions.list(), current: auth.kind === "session" ? auth.session.id : null });
    }
    m = path.match(/^\/api\/auth\/sessions\/([\w-]+)$/);
    if (m && method === "DELETE") {
      const revoked = sessions.revoke(m[1]);
      if (auth.kind === "session" && auth.session.id === m[1]) setSessionCookie(clearSessionCookie(SESSION_COOKIE));
      return json(res, revoked ? 200 : 404, revoked ? { ok: true } : { error: "no such session" });
    }
    return PASS;
  };
}
