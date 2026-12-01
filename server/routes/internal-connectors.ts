import type { ApprovalMode } from "../../shared/approval-mode.ts";
import { connectorAccessDecision } from "../../shared/connector-scopes.ts";
import { connectorCallsIn, outboundCallsIn } from "../../shared/outbound.ts";
import { describeTool } from "../activity.ts";
import * as composio from "../composio.ts";
import type { AppConfig } from "../config.ts";
import { connectorCardDescription, connectorCardText } from "../connector-card-text.ts";
import { connectorRequestItems } from "../connector-request-items.ts";
import { withScopeHint } from "../connector-scope-hint.ts";
import { connectorCallFromFrame, connectorRefusalText, connectorScopeRefusalText, connectorUnrecognizedText, evaluateConnectorTools } from "../connector-verdict.ts";
import { appendDecision } from "../decision-log.ts";
import type { readBody } from "../harness/http.ts";
import type { Proactive } from "../host/proactive.ts";
import type { TeamConnectionsHost } from "../host/team-connections-host.ts";
import type { ManagedDesktopPolicy } from "../managed-policy.ts";
import type { OutboundHold, OutboundHoldAnswer } from "../outbound-hold.ts";
import { READ_AND_DRAFT_REFUSAL, recordsAnswer } from "../read-and-draft.ts";
import type { RoomTurnLevels } from "../room-turn-level.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export interface InternalConnectorDeps<C> {
  cfg: AppConfig;
  dataDir: string;
  store: Pick<Store, "bot" | "messagesFor" | "appendMessage">;
  teamConnections: Pick<TeamConnectionsHost, "relayActor" | "callRefusal" | "connectRefusal">;
  proactive: { fence: Pick<Proactive["fence"], "refusesConnectorCall" | "confines"> };
  managedPolicy: Pick<ManagedDesktopPolicy, "appsCallRefusal" | "appsConnectRefusal">;
  roomTurnLevels: Pick<RoomTurnLevels, "forRequest">;
  sourceApprovalMode(botId: string, threadId: string): ApprovalMode;
  outboundHold: Pick<OutboundHold, "hold" | "reserve">;
  internalCapabilityIsActive(capability: C): boolean;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  threadLanguage(threadId: string): string | undefined;
  maybeResumeConnectors(threadId: string, resumeKey: string): void;
}

export interface InternalConnectorCaller<C> {
  internalCapability: C;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
}

/** The Connected Apps relay a turn calls through, and the connection cards it asks the person for. */
export function createInternalConnectorRoutes<C extends { botId: string; threadId: string; generation: string; connectorsFor?: string }>(deps: InternalConnectorDeps<C>) {
  const {
    cfg, dataDir: DATA_DIR, store, teamConnections, proactive, managedPolicy, roomTurnLevels, sourceApprovalMode, outboundHold,
    internalCapabilityIsActive, connectorThread, threadLanguage, maybeResumeConnectors,
  } = deps;
  const mcp = ({ internalCapability, readInternalBody, requireActiveInternalCapability }: InternalConnectorCaller<C>): RouteHandler => {
    const handle = async ({ req, res, path, method, json }: RouteContext): Promise<unknown> => {
      if (method === "POST" && path === "/api/internal/connectors/mcp") {
        const body = await readInternalBody();
        // Re-read the live bot right before relay, so turning Connected Apps off wins over a request authenticated under the old value.
        let currentSender = store.bot(internalCapability.botId);
        if (!currentSender || currentSender.composio === false || !composio.configured(cfg)) {
          return json(res, 403, { error: "connected apps are not enabled for this bot" });
        }
        // Security: a member's own bridge reaches only their own installation, and only in their own turn.
        const actor = teamConnections.relayActor(internalCapability); if (actor.refusal) return json(res, 200, { jsonrpc: "2.0", id: (body as { id?: unknown }).id ?? null, result: { content: [{ type: "text", text: actor.refusal }], isError: true } });
        // Verdict every tools/call frame against connectorTools; a grants record makes every unrecognized shape a deny.
        const call = connectorCallFromFrame(body);
        let serviceSlugs: readonly string[] = [];
        if (call.kind === "unrecognized" && currentSender.connectorTools !== undefined) {
          appendDecision(DATA_DIR, {
            threadId: internalCapability.threadId,
            botId: currentSender.id,
            botName: currentSender.name,
            tool: call.invoked,
            summary: call.reason,
            decision: "auto-denied",
            source: "connector-scope",
            rule: "connectorTools",
          });
          const refusal = connectorUnrecognizedText(call.invoked, call.reason);
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          return res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: (body as { id?: unknown }).id ?? null,
            result: { content: [{ type: "text", text: refusal }], isError: true },
          }));
        }
        if (call.kind === "tools") {
          // Real connected-service slugs, so an underscored service (bland_ai) is not captured by a plain-prefix grant (bland).
          serviceSlugs = await composio.connectedServiceSlugs(cfg, actor.access);
          requireActiveInternalCapability();
          currentSender = store.bot(internalCapability.botId);
          if (!currentSender || currentSender.composio === false || !composio.configured(cfg)) return json(res, 403, { error: "connected apps are no longer enabled for this bot" });
          const verdict = evaluateConnectorTools(call.names, currentSender.connectorTools, serviceSlugs);
          if (!verdict.allowed) {
            for (const denial of verdict.denials) {
              appendDecision(DATA_DIR, {
                threadId: internalCapability.threadId,
                botId: currentSender.id,
                botName: currentSender.name,
                tool: denial.tool,
                summary: denial.service === null
                  ? "tool name does not name a service"
                  : denial.onGrantedService
                    ? "tool is not in this service's grant"
                    : "service is not granted",
                decision: "auto-denied",
                source: "connector-scope",
                rule: denial.service ? "connectorTools." + denial.service : "connectorTools",
              });
            }
            const refusal = connectorRefusalText(verdict.denials);
            res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
            return res.end(JSON.stringify({
              jsonrpc: "2.0",
              id: (body as { id?: unknown }).id ?? null,
              result: { content: [{ type: "text", text: refusal }], isError: true },
            }));
          }
          appendDecision(DATA_DIR, {
            threadId: internalCapability.threadId,
            botId: currentSender.id,
            botName: currentSender.name,
            tool: call.names[0],
            summary: ("allowed " + call.names.join(", ")).slice(0, 240),
            decision: "auto-approved",
            source: "connector-scope",
            rule: verdict.rule,
          });
        }
        // Below Full access, a tools/call that sends something waits on a card or spends the daily allowance.
        const rpc = body && typeof body === "object" && !Array.isArray(body)
          ? (body as { id?: unknown; method?: unknown; params?: unknown })
          : null;
        const rpcParams = rpc?.params && typeof rpc.params === "object" && !Array.isArray(rpc.params)
          ? (rpc.params as { name?: unknown; arguments?: unknown })
          : null;
        const outboundCalls = rpc?.method === "tools/call" && typeof rpcParams?.name === "string"
          ? outboundCallsIn(rpcParams.name, rpcParams.arguments)
          : [];
        const outboundTool = outboundCalls.length ? outboundCalls[0].slug : null;
        const refuseOutbound = (text: string) => {
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          return res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc?.id ?? null, result: { content: [{ type: "text", text }], isError: true } }));
        };
        // An app this bot may not touch is refused outright, never turned into a question for the person.
        const connectorCalls = rpc?.method === "tools/call" && typeof rpcParams?.name === "string"
          ? connectorCallsIn(rpcParams.name, rpcParams.arguments)
          : [];
        if (proactive.fence.refusesConnectorCall(currentSender, internalCapability.threadId, body)) return refuseOutbound(READ_AND_DRAFT_REFUSAL);
        const scopeRefusal = managedPolicy.appsCallRefusal(connectorCalls, serviceSlugs) ?? await teamConnections.callRefusal(internalCapability, connectorCalls); if (scopeRefusal) return refuseOutbound(scopeRefusal);
        const access = connectorAccessDecision(currentSender.connectorScopes, connectorCalls, serviceSlugs);
        if (!access.ok) {
          const described = describeTool(access.slug);
          const appName = described.app ?? access.toolkit;
          appendDecision(DATA_DIR, {
            threadId: internalCapability.threadId, botId: currentSender.id, botName: currentSender.name,
            tool: access.slug, decision: "auto-denied", source: "connector-scope", rule: `scope:${access.toolkit}:${access.reason}`,
          });
          return refuseOutbound(connectorScopeRefusalText(call, access.reason, currentSender.name, appName, described.label));
        }
        const opaque = connectorCalls.some(call => call.slug === "COMPOSIO_PROXY_EXECUTE");
        if (opaque && currentSender.connectorTools !== undefined) return refuseOutbound("FluffyBot cannot verify this code against this bot's tool grants. Use a direct app tool.");
        // A room turn can run at a Chief's delegated level, which only the room handoff carries.
        const sendsFreely = () => roomTurnLevels.forRequest(internalCapability.threadId, internalCapability.botId,
          () => sourceApprovalMode(internalCapability.botId, internalCapability.threadId)) === "full";
        const fullAccess = outboundTool !== null && sendsFreely();
        const held: OutboundHoldAnswer = outboundTool && !fullAccess
          ? await outboundHold.hold({
            bot: currentSender, threadId: internalCapability.threadId, tool: outboundTool, calls: outboundCalls, opaque, fullAccess,
            active: () => internalCapabilityIsActive(internalCapability),
          })
          : { ok: true, approved: false };
        if (!held.ok) return refuseOutbound(held.text);
        const outboundApproved = held.approved;
        if (outboundApproved) requireActiveInternalCapability();
        let dispatchRefusal: string | undefined;
        const refuseDispatch: (text: string) => never = (text) => {
          dispatchRefusal = text;
          throw new Error(text);
        };
        let upstream: Awaited<ReturnType<typeof composio.relayMcp>>;
        try { upstream = await composio.relayMcp(
          cfg,
          body,
          Array.isArray(req.headers["mcp-session-id"])
            ? req.headers["mcp-session-id"][0]
            : req.headers["mcp-session-id"],
          () => {
            requireActiveInternalCapability();
            const fresh = store.bot(internalCapability.botId);
            if (!fresh || fresh.composio === false || !composio.configured(cfg) || managedPolicy.appsCallRefusal(connectorCalls, serviceSlugs)) refuseDispatch("Connected apps were disabled while this call waited.");
            const freshAccess = connectorAccessDecision(fresh.connectorScopes, connectorCalls, serviceSlugs);
            if (!freshAccess.ok || (opaque && fresh.connectorTools !== undefined) ||
                (call.kind === "tools" && !evaluateConnectorTools(call.names, fresh.connectorTools, serviceSlugs).allowed) ||
                (call.kind === "unrecognized" && fresh.connectorTools !== undefined)) {
              refuseDispatch("This bot's connected-app permissions changed. The call was not run.");
            }
            if (outboundTool) {
              try {
                outboundHold.reserve({
                  bot: fresh, threadId: internalCapability.threadId, tool: outboundTool, calls: outboundCalls, opaque,
                  fullAccess: fullAccess && sendsFreely(), approved: outboundApproved,
                });
              } catch (error) {
                refuseDispatch(error instanceof Error ? error.message : String(error));
              }
            }
          }, undefined, actor.access,
        ); } catch (error) {
          if (dispatchRefusal) return refuseOutbound(dispatchRefusal);
          throw error;
        }
        const headers: Record<string, string> = {
          "content-type": upstream.contentType,
          "cache-control": "no-store",
        };
        if (upstream.transportSessionId) headers["mcp-session-id"] = upstream.transportSessionId;
        res.writeHead(upstream.status, headers);
        return res.end(Buffer.from(withScopeHint(proactive.fence.confines(internalCapability.threadId) ? recordsAnswer(upstream.bytes, upstream.contentType) : upstream.bytes, upstream.contentType, connectorCalls.map((call) => call.slug))));
      }
      return PASS;
    };
    return async (ctx) => (await handle(ctx) !== PASS ? undefined : PASS);
  };
  const request = ({ internalCapability, readInternalBody, requireActiveInternalCapability }: InternalConnectorCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/connectors/request") {
        const body = await readInternalBody();
        const botId = String(body.botId ?? "");
        const threadId = String(body.threadId ?? "");
        const resumeKey = String(body.resumeKey ?? "");
        const items = connectorRequestItems(Array.isArray(body.items) ? body.items : Array.isArray(body.slugs) ? body.slugs : []);
        const slugs = [...new Set(items.map((item) => item.slug))];
        const owner = connectorThread(botId, threadId);
        if (!owner) return json(res, 403, { error: "conversation does not belong to this bot" });
        if (!/^[\w-]{8,100}$/.test(resumeKey)) return json(res, 400, { error: "invalid resume key" });
        if (!items.length || items.length > 12) return json(res, 400, { error: "one to twelve valid connection requests are required" });
        if (!composio.configured(cfg) || owner.bot.composio === false) {
          return json(res, 409, { error: "connected apps are not enabled for this bot" });
        }
        if (owner.bot.connectorScopes) {
          const outside = slugs.find((slug) => !owner.bot.connectorScopes?.apps[slug]);
          if (outside) {
            appendDecision(DATA_DIR, {
              threadId, botId: owner.bot.id, botName: owner.bot.name,
              tool: "COMPOSIO_MANAGE_CONNECTIONS", summary: outside, decision: "auto-denied", source: "connector-scope", rule: `scope:${outside}:app`,
            });
            return json(res, 403, { error: `${owner.bot.name} has not been given access to ${outside}; allow it under the bot's Access settings first` });
          }
        }
        const scopedLine = managedPolicy.appsConnectRefusal(slugs) ?? teamConnections.connectRefusal(internalCapability, slugs); if (scopedLine) return json(res, 409, { error: scopedLine });
        const authConfigNote = await composio.prepareConnectionAuthConfigs(cfg, items);
        const connectionState: Record<string, { connected?: boolean }> = await composio.connectionStatus(cfg, slugs).catch(() => ({}));
        requireActiveInternalCapability();
        const messageIds: string[] = [];
        for (const item of items) {
          const existing = store.messagesFor(threadId).find(
            (message) => message.connector?.resumeKey === resumeKey && message.connector.slug === item.slug
              && (message.connector.alias ?? "").toLowerCase() === (item.alias ?? "").toLowerCase(),
          );
          if (existing) {
            messageIds.push(existing.id);
            continue;
          }
          const toolkit = await composio.toolkitCard(cfg, item.slug);
          requireActiveInternalCapability();
          const connected = connectionState[item.slug]?.connected === true;
          const status = item.alias ? "required" : connected ? "connected" : "required";
          const language = threadLanguage(threadId);
          // The app catalog's own words, when it has some, are English; ours are in the person's language.
          const description = item.alias ? connectorCardDescription(toolkit.label, item.alias, language) : toolkit.blurb || connectorCardDescription(toolkit.label, undefined, language);
          const message = store.appendMessage(threadId, {
            role: "bot",
            kind: "connector",
            text: connectorCardText(toolkit.label, item.alias, language),
            ...(owner.group ? { from: { botId: owner.bot.id, name: owner.bot.name, color: owner.bot.color } } : {}),
            connector: {
              slug: item.slug,
              label: toolkit.label,
              description,
              status,
              resumeKey,
              ...(item.alias ? { alias: item.alias } : {}),
            },
          });
          messageIds.push(message.id);
        }
        maybeResumeConnectors(threadId, resumeKey);
        return json(res, 200, { messageIds, ...(authConfigNote ? { authConfigNote } : {}) });
      }
      return PASS;
    };
  return { mcp, request };
}
