import { ATTACHMENTS_DIR } from "../attachments.ts";
import type { ChatApps } from "../chat-apps.ts";
import { createAgentCard, type AgentCardStore } from "../chat-widgets.ts";
import type { LocalVmTarget } from "../container-computer.ts";
import type { Handoffs } from "../delta-context.ts";
import type { readBody } from "../harness/http.ts";
import type { BotRecord, GroupRecord } from "../store.ts";
import { TOOL_RESULT_MAX_CHARS, type ToolResults } from "../tool-results.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface InternalTurnOutputDeps<C> {
  store: AgentCardStore;
  chatApps: Pick<ChatApps, "createAppCard" | "recordMcpAppCall">;
  toolResults: Pick<ToolResults, "save" | "read">;
  handoffs: Pick<Handoffs, "authored">;
  ingestEngineHook(capability: C, body: unknown): unknown;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  messageFileRootsForThread(senderId: string, threadId: string): string[];
  attachmentVmForTurn(capability: C): Promise<LocalVmTarget | undefined>;
}

export interface InternalTurnOutputCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
}

/** An engine hook, a tool result saved for later reads, and an options card the bot posts in its own conversation. */
export function createInternalTurnOutputRoutes<C extends { botId: string; threadId: string; generation: string }>(deps: InternalTurnOutputDeps<C>) {
  const { store, chatApps, toolResults, handoffs, ingestEngineHook, connectorThread, messageFileRootsForThread, attachmentVmForTurn } = deps;
  return ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability }: InternalTurnOutputCaller<C>): RouteHandler =>
    async ({ res, url, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/hook") {
        const body = await readInternalBody();
        return json(res, 200, ingestEngineHook(internalCapability, body));
      }
      if (method === "POST" && path === "/api/internal/tool-result") {
        const body = await readInternalBody();
        if (!body || typeof body.text !== "string" || !body.text || body.text.length > TOOL_RESULT_MAX_CHARS ||
          (body.truncated !== undefined && typeof body.truncated !== "boolean")) {
          return json(res, 400, { error: "Expected bounded text and an optional truncated boolean." });
        }
        return json(res, 201, toolResults.save(internalCapability, body.text, body.truncated));
      }
      if (method === "GET" && path === "/api/internal/tool-result") {
        const id = url.searchParams.get("id") ?? "";
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!/^r-[0-9a-f-]{36}$/.test(id) || !Number.isSafeInteger(offset) || offset < 0) {
          return json(res, 400, { error: "Expected a saved result id and a non-negative integer offset." });
        }
        const result = toolResults.read(internalCapability, id, offset);
        return result ? json(res, 200, result) : json(res, 404, { error: "Saved result unavailable in this bot's conversation, expired, or offset out of range. Do not repeat an action to retrieve its output." });
      }
      if (method === "POST" && path === "/api/internal/options-card") {
        if (!connectorThread(internalSender.id, internalCapability.threadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const body = await readInternalBody();
        requireActiveInternalCapability();
        const result = await createAgentCard({
          store,
          bot: internalSender, apps: chatApps, folders: async () => ({ roots: messageFileRootsForThread(internalSender.id, internalCapability.threadId).filter((root) => root !== ATTACHMENTS_DIR), vmWorkspace: (await attachmentVmForTurn(internalCapability))?.workspaceDir ?? null }),
          threadId: internalCapability.threadId,
          input: body, authored: (id) => handoffs.authored(internalCapability.threadId, internalCapability.generation, id),
        });
        return result.ok
          ? json(res, 201, { messageId: result.messageId, ...("masked" in result && result.masked ? { masked: true } : {}) })
          : json(res, result.status, { error: result.error });
      }
      return PASS;
    };
}
