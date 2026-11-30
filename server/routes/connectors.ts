import * as composio from "../composio.ts";
import type { AppConfig } from "../config.ts";
import type { HighLevelHost } from "../highlevel/host.ts";
import { isMcpSignInCard, type McpSignInCards } from "../host/mcp-sign-in-cards.ts";
import type { Phones } from "../host/phones.ts";
import type { RoutineHoldsHost } from "../host/routine-holds-host.ts";
import type { ManagedDesktopPolicy } from "../managed-policy.ts";
import type { Store } from "../store.ts";
import type { WireMessage } from "../../shared/wire.ts";
import { PASS, type RouteHandler } from "./table.ts";

const CONNECTOR_CARD = /^\/api\/bots\/[\w-]+\/connector-cards\//;

export interface ConnectorRouteDeps {
  cfg: AppConfig;
  desktopManaged: boolean;
  /** null off a Cloud home. */
  cloudHome: unknown;
  store: Pick<Store, "patchMessage">;
  highlevelHost: Pick<HighLevelHost, "toolListing">;
  phones: Pick<Phones, "toolListing">;
  managedPolicy: Pick<ManagedDesktopPolicy, "appRefusal">;
  routineHolds: Pick<RoutineHoldsHost, "connections"> | null;
  mcpSignInCards: Pick<McpSignInCards, "route">;
  connectorMessage(botId: string, threadId: string, messageId: string): WireMessage | null;
  maybeResumeConnectors(threadId: string, resumeKey: string): boolean;
  releaseCardNode(threadId: string, messageId: string, reason: string): void;
}

/** Composio apps: the catalog, what is connected, and the Connect cards a bot posts in a chat. */
export function createConnectorRoutes(deps: ConnectorRouteDeps): RouteHandler {
  const {
    cfg, desktopManaged: DESKTOP_MANAGED, cloudHome: CLOUD_HOME, store, highlevelHost, phones, managedPolicy, routineHolds, mcpSignInCards,
    connectorMessage, maybeResumeConnectors, releaseCardNode,
  } = deps;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/connectors") && !CONNECTOR_CARD.test(path)) return PASS;
    let m: RegExpMatchArray | null = null;

    if (method === "GET" && path === "/api/connectors/catalog") {
      const { cards, source, pagination } = await composio.listToolkits(cfg);
      return json(res, 200, {
        configured: composio.configured(cfg),
        mode: composio.connectionMode(cfg),
        setup: composio.connectorSetup(cfg, DESKTOP_MANAGED || CLOUD_HOME !== null),
        source,
        cards,
        ...(pagination ? { pagination } : {}),
      });
    }
    if (method === "GET" && path === "/api/connectors/connected") {
      const availability = composio.connectorAvailability(cfg);
      if (availability !== "configured") {
        return json(res, 200, {
          configured: false,
          credentialStore: availability === "unreadable" ? "unavailable" : "ok",
          services: {},
        });
      }
      const inventory = await composio.connectedServicesInventory(cfg);
      return json(res, 200, {
        configured: true,
        credentialStore: "ok",
        inventoryComplete: inventory.complete,
        services: inventory.services,
      });
    }
    if (method === "GET" && path === "/api/connectors/tools") {
      const availability = composio.connectorAvailability(cfg);
      const highlevelTools = { ...highlevelHost.toolListing(), ...phones.toolListing() };
      if (availability !== "configured") {
        return json(res, 200, { configured: Object.keys(highlevelTools).length > 0, services: highlevelTools });
      }
      try {
        return json(res, 200, { configured: true, services: { ...await composio.listConnectorTools(cfg), ...highlevelTools } });
      } catch (e) {
        return json(res, 502, { configured: true, services: {}, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (method === "GET" && path === "/api/connectors") {
      const services = (url.searchParams.get("services") ?? "").split(",").filter(Boolean);
      const availability = composio.connectorAvailability(cfg);
      if (availability !== "configured") {
        return json(res, 200, {
          configured: false,
          credentialStore: availability === "unreadable" ? "unavailable" : "ok",
          services: {},
        });
      }
      const status = await composio.connectionStatus(cfg, services.length ? services : composio.CURATED_SLUGS);
      return json(res, 200, { configured: true, services: status });
    }
    m = path.match(/^\/api\/connectors\/([\w-]+)\/authorize$/);
    if (m && method === "POST") {
      const body = await readBody(req); const refused = managedPolicy.appRefusal(m[1]); if (refused) return json(res, 403, { error: refused, code: "managed_policy" });
      const started = await composio.authorizeService(cfg, m[1], body.alias); void routineHolds?.connections("added"); return json(res, 200, started);
    }
    m = path.match(/^\/api\/connectors\/([\w-]+)\/accounts\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/);
    if (m && method === "DELETE") { const removed = await composio.removeAccount(cfg, m[1], m[2]); void routineHolds?.connections("removed"); return json(res, 200, removed); }
    m = path.match(/^\/api\/connectors\/([\w-]+)$/);
    if (m && method === "DELETE") { const removed = await composio.removeService(cfg, m[1]); void routineHolds?.connections("removed"); return json(res, 200, removed); }

    // The browser auth URL goes only to this local UI and is never stored in the transcript.
    m = path.match(/^\/api\/bots\/([\w-]+)\/connector-cards\/([\w-]+)\/(authorize|status|resume|dismiss)$/);
    if (m) {
      const body = method === "POST" ? await readBody(req) : {};
      const threadId = String(method === "GET" ? url.searchParams.get("threadId") ?? "" : body.threadId ?? "");
      const message = connectorMessage(m[1], threadId, m[2]);
      if (!message?.connector) return json(res, 404, { error: "no such connection request" });
      if (isMcpSignInCard(message)) {
        res.setHeader("Cache-Control", "no-store");
        const answer = await mcpSignInCards.route(m[3], method, { auth, req, threadId, message });
        return json(res, answer.status, answer.body);
      }
      const connector = message.connector;
      // Members reach authorize for an MCP server's Sign in card; connecting an app stays an admin's.
      if (m[3] === "authorize" && !auth.scopes.includes("admin")) return json(res, 403, { error: "forbidden: this session lacks the admin scope" });
      if (m[3] === "authorize" && method === "POST") { const refused = managedPolicy.appRefusal(connector.slug); if (refused) return json(res, 403, { error: refused, code: "managed_policy" });
        const alias = composio.normalizeAccountAlias(typeof body.alias === "string" ? body.alias : undefined) ?? connector.alias;
        store.patchMessage(threadId, message.id, { connector: { ...connector, alias, status: "authorizing", error: undefined, dismissed: false } });
        try {
          const started = await composio.authorizeService(cfg, connector.slug, alias); void routineHolds?.connections("added"); return json(res, 200, started);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          store.patchMessage(threadId, message.id, {
            connector: { ...connector, status: "failed", error: detail.slice(0, 180) },
          });
          throw error;
        }
      }
      if (m[3] === "status" && method === "GET") {
        const service = (await composio.connectionStatus(cfg, [connector.slug]))[connector.slug];
        // A different active account must never complete a second-account card; missing alias metadata stays pending.
        const account = connector.alias
          ? service?.accounts?.find((item) => item.alias?.trim().toLowerCase() === connector.alias!.toLowerCase())
          : undefined;
        const state = connector.alias ? {
          connected: /^active$/i.test(account?.status ?? ""),
          pending: /^(initiated|initializing|pending)$/i.test(account?.status ?? ""),
          status: account?.status ?? "not_connected",
        } : service;
        const failed = /failed|expired|revoked|error/i.test(state?.status ?? "");
        const next = {
          ...connector,
          status: state?.connected ? ("connected" as const) : failed ? ("failed" as const) : ("authorizing" as const),
          error: failed ? `Connection ${state?.status ?? "failed"}` : undefined,
        };
        store.patchMessage(threadId, message.id, { connector: next });
        if (state?.connected) maybeResumeConnectors(threadId, connector.resumeKey);
        return json(res, 200, { connected: Boolean(state?.connected), pending: Boolean(state?.pending), status: state?.status });
      }
      if (m[3] === "resume" && method === "POST") {
        const resumed = maybeResumeConnectors(threadId, connector.resumeKey);
        return resumed
          ? json(res, 200, { resumed: true })
          : json(res, 409, { error: "finish connecting every requested app first" });
      }
      if (m[3] === "dismiss" && method === "POST") {
        store.patchMessage(threadId, message.id, { connector: { ...connector, dismissed: true } });
        releaseCardNode(threadId, message.id, "The connection request was dismissed");
        return json(res, 200, { dismissed: true });
      }
      return json(res, 405, { error: "method not allowed" });
    }
    return PASS;
  };
}
