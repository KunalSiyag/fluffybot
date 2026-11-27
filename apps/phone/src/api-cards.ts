import { jsonInit, responseError } from "./api";
import type { Session } from "./types";

const id = encodeURIComponent;

async function post<T>(session: Session, path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const init = jsonInit(session.token, "POST", body);
  const response = await fetch(`${session.origin}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), ...headers } });
  if (!response.ok) throw await responseError(response);
  return (await response.json().catch(() => ({}))) as T;
}

const cardPath = (botId: string, family: string, messageId: string, action: string) =>
  `/api/bots/${id(botId)}/${family}/${id(messageId)}/${action}`;

/**
 * An MCP server's sign-in returns to the origin the request proves it came from. A native app sends no Origin, so it
 * names the FluffyBot it is signed in to; the server takes it only when it matches the address the request reached.
 */
export function authorizeConnector(session: Session, botId: string, messageId: string, threadId: string): Promise<{ url?: string }> {
  return post(session, cardPath(botId, "connector-cards", messageId, "authorize"), { threadId }, { origin: session.origin });
}

export async function connectorConnected(session: Session, botId: string, messageId: string, threadId: string): Promise<boolean> {
  const response = await fetch(
    `${session.origin}${cardPath(botId, "connector-cards", messageId, "status")}?threadId=${id(threadId)}`,
    jsonInit(session.token),
  );
  if (!response.ok) throw await responseError(response);
  const body = (await response.json()) as { connected?: unknown };
  return body.connected === true;
}

export function connectorAction(session: Session, botId: string, messageId: string, threadId: string, action: "resume" | "dismiss") {
  return post(session, cardPath(botId, "connector-cards", messageId, action), { threadId });
}

export function saveCustomSecret(session: Session, botId: string, messageId: string, threadId: string, value: string) {
  return post(session, cardPath(botId, "secret-cards", messageId, "save"), { threadId, value });
}

export function secretAction(session: Session, botId: string, messageId: string, threadId: string, action: "provided" | "resume" | "dismiss") {
  return post(session, cardPath(botId, "secret-cards", messageId, action), { threadId });
}

export function answerSignIn(session: Session, botId: string, messageId: string, threadId: string, choice: "done" | "cancel") {
  return post(session, cardPath(botId, "sign-in-cards", messageId, choice), { threadId });
}
