import { AgentMailError } from "../agentmail.ts";
import { EmailRefusal, type BotEmail } from "../bot-email.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

const BOT_EMAIL = /^\/api\/bots\/([\w-]+)\/email$/;

function failure(error: unknown): { status: number; error: string } {
  if (error instanceof EmailRefusal) return { status: error.status, error: error.message };
  if (error instanceof AgentMailError) return { status: error.status >= 500 ? 502 : error.status === 429 ? 429 : 409, error: error.message };
  throw error;
}

/** The person's side: a bot's address, and giving or taking it away. Admin scope, as every unlisted route. */
export function createBotEmailRoutes(deps: { email: BotEmail; botExists: (botId: string) => boolean; keySet: () => boolean }): RouteHandler {
  return async ({ res, path, method, json }) => {
    const match = path.match(BOT_EMAIL);
    if (!match || !["GET", "POST", "DELETE"].includes(method)) return PASS;
    const botId = match[1]!;
    if (!deps.botExists(botId)) return json(res, 404, { error: "no such bot" });
    try {
      if (method === "POST") await deps.email.enable(botId);
      if (method === "DELETE") await deps.email.disable(botId);
      return json(res, 200, { address: deps.email.address(botId), keySet: deps.keySet() });
    } catch (error) {
      const { status, error: text } = failure(error);
      return json(res, status, { error: text });
    }
  };
}

/** Only dispatch inside the internal capability gate, with its guarded body reader. */
export function createInternalEmailRoutes(deps: {
  readBody(): ReturnType<RouteContext["readBody"]>;
  reply(messageId: string, text: string): Promise<{ to: string }>;
}): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== "/api/internal/email/reply") return PASS;
    const body = await deps.readBody();
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "request body must be a JSON object" });
    const messageId = typeof body.message_id === "string" ? body.message_id.trim() : "";
    const text = typeof body.text === "string" ? body.text : "";
    if (!messageId) return json(res, 400, { error: "message_id is required" });
    try {
      const { to } = await deps.reply(messageId, text);
      return json(res, 200, { text: `Sent to ${to}.` });
    } catch (error) {
      const { status, error: text } = failure(error);
      return json(res, status, { error: text });
    }
  };
}
