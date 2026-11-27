import { jsonInit, responseError } from "./api";
import type { Session } from "./types";

export interface BotEmailState {
  address: string | null;
  keySet: boolean;
}

async function send<T>(session: Session, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${session.origin}${path}`, jsonInit(session.token, method, body));
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

const botEmailPath = (botId: string) => `/api/bots/${encodeURIComponent(botId)}/email`;

export const loadBotEmail = (session: Session, botId: string) => send<BotEmailState>(session, botEmailPath(botId));
export const giveBotEmail = (session: Session, botId: string) => send<BotEmailState>(session, botEmailPath(botId), "POST", {});
export const removeBotEmail = (session: Session, botId: string) => send<BotEmailState>(session, botEmailPath(botId), "DELETE", {});
export const saveAgentMailKey = (session: Session, key: string) => send<unknown>(session, "/api/config", "PATCH", { agentmail: { key } });
