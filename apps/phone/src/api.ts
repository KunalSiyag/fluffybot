import type { AuthFlow, Bot, InstanceInfo, Message, PairResponse, Session } from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function randomId(length: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

export async function responseError(response: Response): Promise<ApiError> {
  const body = await response.text();
  return new ApiError(body || `${response.status} ${response.statusText}`, response.status);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

export function jsonInit(token: string | undefined, method = "GET", body?: unknown): RequestInit {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export function normalizeServerInput(value: string): { origin: string; code?: string } {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("Enter your Dotbox server address.");
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Error("Enter a valid server address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The server address must use HTTP or HTTPS.");
  }
  const hashCode = new URLSearchParams(url.hash.replace(/^#/, "")).get("code");
  const pathCode = url.pathname.match(/^\/pair\/([^/]+)\/?$/)?.[1];
  const code = hashCode?.trim() || pathCode?.trim() || undefined;
  return { origin: url.origin, ...(code ? { code } : {}) };
}

export async function fetchEnvironment(origin: string): Promise<{
  environmentId: string;
  label: string;
  capabilities?: { gmiSignIn?: boolean };
}> {
  return request(`${origin}/.well-known/openmausbot/environment`);
}

export async function pairWithCode(origin: string, code: string): Promise<PairResponse> {
  return request<PairResponse>(`${origin}/api/auth/pair`, jsonInit(undefined, "POST", {
    code: code.trim(),
    label: "Dotbox phone",
    attemptId: randomId(16),
  }));
}

export async function pairWithGmiKey(origin: string, key: string): Promise<PairResponse> {
  const result = await request<{ code: string }>(`${origin}/api/auth/gmi`, jsonInit(undefined, "POST", { key }));
  return pairWithCode(origin, result.code);
}

export async function loadBots(session: Session): Promise<Bot[]> {
  const result = await request<{ bots: Bot[] }>(`${session.origin}/api/bots?messages=50`, jsonInit(session.token));
  return result.bots;
}

export async function createBot(session: Session, name: string): Promise<Bot> {
  const result = await request<{ bot: Bot }>(
    `${session.origin}/api/bots`,
    jsonInit(session.token, "POST", { name }),
  );
  return result.bot;
}

export async function renameBot(session: Session, botId: string, name: string): Promise<Bot> {
  const result = await request<{ bot: Bot }>(
    `${session.origin}/api/bots/${encodeURIComponent(botId)}`,
    jsonInit(session.token, "PATCH", { name }),
  );
  return result.bot;
}

export type PlanUsage = {
  providers: Array<{
    ok: boolean;
    weekly: { available: boolean; usedPercent: number | null };
  }>;
};

export async function loadPlanUsage(session: Session): Promise<PlanUsage> {
  return request(`${session.origin}/api/plan-usage`, jsonInit(session.token));
}

export async function openThread(session: Session, botId: string, threadId: string): Promise<Message[]> {
  const result = await request<{ bot: Bot }>(
    `${session.origin}/api/bots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(threadId)}?messages=50`,
    jsonInit(session.token, "POST", {}),
  );
  return result.bot.messages ?? [];
}

export async function loadOlderMessages(
  session: Session,
  threadId: string,
  before: string,
): Promise<{ messages: Message[]; hasMore: boolean }> {
  return request(
    `${session.origin}/api/threads/${encodeURIComponent(threadId)}/messages?limit=50&before=${encodeURIComponent(before)}`,
    jsonInit(session.token),
  );
}

export async function sendMessage(
  session: Session,
  botId: string,
  threadId: string,
  text: string,
  sendId: string,
): Promise<{ ok: boolean; threadId?: string; message?: Message; queued?: boolean; queueId?: string }> {
  return request(
    `${session.origin}/api/bots/${encodeURIComponent(botId)}/messages`,
    jsonInit(session.token, "POST", { text, threadId, sendId }),
  );
}

export async function respondToCard(
  session: Session,
  threadId: string,
  requestId: string,
  response: { behavior: "allow" | "deny" | "answer"; message?: string },
): Promise<void> {
  await request(
    `${session.origin}/api/threads/${encodeURIComponent(threadId)}/respond`,
    jsonInit(session.token, "POST", {
      requestId,
      ...response,
      always: false,
      rememberCommand: false,
      dismiss: false,
    }),
  );
}

export async function createLiveViewCode(session: Session): Promise<string> {
  const result = await request<{ code: string }>(
    `${session.origin}/api/auth/pairing`,
    jsonInit(session.token, "POST", { label: "Phone live view", scopes: ["admin"] }),
  );
  return result.code;
}

export async function loadInstances(session: Session): Promise<InstanceInfo[]> {
  const result = await request<{ instances: InstanceInfo[] }>(`${session.origin}/api/instances`, jsonInit(session.token));
  return result.instances;
}

export async function startInstanceAuth(session: Session, instanceId: string): Promise<AuthFlow> {
  const result = await request<{ auth: AuthFlow }>(
    `${session.origin}/api/instances/${encodeURIComponent(instanceId)}/auth/start`,
    jsonInit(session.token, "POST", {}),
  );
  return result.auth;
}

export async function loadInstanceAuthStatus(session: Session, instanceId: string, flowId: string): Promise<AuthFlow> {
  const result = await request<{ auth: AuthFlow }>(
    `${session.origin}/api/instances/${encodeURIComponent(instanceId)}/auth/status?flowId=${encodeURIComponent(flowId)}`,
    jsonInit(session.token),
  );
  return result.auth;
}

export async function completeInstanceAuth(session: Session, instanceId: string, flowId: string, code: string): Promise<void> {
  await request(
    `${session.origin}/api/instances/${encodeURIComponent(instanceId)}/auth/complete`,
    jsonInit(session.token, "POST", { flowId, code }),
  );
}

export async function downloadMessageFile(
  session: Session,
  threadId: string,
  messageId: string,
  path: string,
): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
  const response = await fetch(
    `${session.origin}/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/file`,
    jsonInit(session.token, "POST", { path }),
  );
  if (!response.ok) throw await responseError(response);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mimeType: response.headers.get("content-type"),
  };
}
