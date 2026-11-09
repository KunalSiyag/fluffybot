import Constants from "expo-constants";
import { FileSystemUploadType, uploadAsync } from "expo-file-system/legacy";
import type { AuthFlow, Bot, Group, InstanceInfo, Message, PairResponse, Responder, Session } from "./types";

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

export function uuid(): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = "4";
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  const s = hex.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

function readableError(body: string, response: Response): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    // not JSON
  }
  return body || `${response.status} ${response.statusText}`;
}

export async function responseError(response: Response): Promise<ApiError> {
  return new ApiError(readableError(await response.text(), response), response.status);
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

const api = (session: Session, path: string) => `${session.origin}${path}`;
const id = encodeURIComponent;

export function authHeaders(session: Session): Record<string, string> {
  return { authorization: `Bearer ${session.token}` };
}

export function attachmentUrl(session: Session, path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  if (path.startsWith("/api/")) return `${session.origin}${path}`;
  const name = path.split(/[\\/]/).pop() ?? path;
  return `${session.origin}/api/attachments/${id(name)}`;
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

const GMI_AGENTS_API = "https://api.gmi-serving.com/v1/agents";
const GMI_DEPLOYMENT = "dotbox";

/** GMI's agents API knows the deployment's current endpoint, which changes on every redeploy. */
export async function discoverServer(key: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${GMI_AGENTS_API}/deployments/${GMI_DEPLOYMENT}/tasks`, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    });
  } catch {
    throw new Error("GMI could not be reached. Check your connection and try again.");
  }
  if (response.status === 401 || response.status === 403) throw new Error("GMI refused that key. Copy it again from the GMI console.");
  if (!response.ok) throw new Error(`GMI could not find your Dotbox server (${response.status}). Try again in a moment.`);
  const body = (await response.json().catch(() => null)) as { items?: Array<{ task_status?: string; endpoint_url?: string }> } | null;
  const running = (body?.items ?? []).find((task) => task.task_status === "running" && task.endpoint_url?.startsWith("https://"));
  if (!running?.endpoint_url) throw new Error("Your Dotbox server is not running right now. Try again in a minute.");
  return new URL(running.endpoint_url).origin;
}

/** When Expo Go loaded this app from a Dotbox server, that server is the one to sign in to. */
export function servingOrigin(): string | null {
  const host = Constants.expoConfig?.hostUri;
  if (!host || host.includes(":")) return null;
  return `https://${host}`;
}

export async function findServer(key: string, address?: string): Promise<string> {
  if (address?.trim()) return normalizeServerInput(address).origin;
  const served = servingOrigin();
  if (served) {
    try {
      await fetchEnvironment(served);
      return served;
    } catch {
      // the host that served the app is not a Dotbox server; ask GMI instead
    }
  }
  return discoverServer(key);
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

export interface AuthSession {
  kind: string;
  id?: string;
  label?: string;
  scopes?: string[];
  email?: string;
  owner?: boolean;
  expiresAt?: number;
}

export async function loadAuthSession(session: Session): Promise<AuthSession> {
  return request(api(session, "/api/auth/session"), jsonInit(session.token));
}

export async function signOutSession(session: Session): Promise<void> {
  await fetch(api(session, "/api/auth/logout"), jsonInit(session.token, "POST", {})).catch(() => undefined);
}

export interface BotsSnapshot { bots: Bot[]; groups?: Group[]; sections?: string[] }

export async function loadBots(session: Session): Promise<BotsSnapshot> {
  return request<BotsSnapshot>(api(session, "/api/bots?messages=50"), jsonInit(session.token));
}

export async function createBot(session: Session, name: string): Promise<Bot> {
  const result = await request<{ bot: Bot }>(api(session, "/api/bots"), jsonInit(session.token, "POST", { name }));
  return result.bot;
}

export interface BotProfilePatch {
  name?: string;
  title?: string;
  description?: string;
  notifications?: boolean;
}

export async function patchBotProfile(session: Session, botId: string, patch: BotProfilePatch): Promise<Bot> {
  const result = await request<{ bot: Bot }>(api(session, `/api/bots/${id(botId)}/profile`), jsonInit(session.token, "PATCH", patch));
  return result.bot;
}

export async function patchBot(session: Session, botId: string, patch: Record<string, unknown>): Promise<Bot> {
  const result = await request<{ bot: Bot }>(api(session, `/api/bots/${id(botId)}`), jsonInit(session.token, "PATCH", patch));
  return result.bot;
}

export async function deleteBot(session: Session, botId: string): Promise<void> {
  await request(api(session, `/api/bots/${id(botId)}`), jsonInit(session.token, "DELETE"));
}

export async function openThread(session: Session, botId: string, threadId: string): Promise<Bot> {
  const result = await request<{ bot: Bot }>(
    api(session, `/api/bots/${id(botId)}/tasks/${id(threadId)}?messages=50`),
    jsonInit(session.token, "POST", {}),
  );
  return result.bot;
}

export async function createTask(session: Session, botId: string): Promise<{ bot: Bot; task: { threadId: string; title: string } }> {
  return request(api(session, `/api/bots/${id(botId)}/tasks`), jsonInit(session.token, "POST", { select: true }));
}

export async function deleteTask(session: Session, botId: string, threadId: string): Promise<Bot> {
  const result = await request<{ bot: Bot }>(api(session, `/api/bots/${id(botId)}/tasks/${id(threadId)}`), jsonInit(session.token, "DELETE"));
  return result.bot;
}

export async function loadOlderMessages(
  session: Session,
  threadId: string,
  before: string,
): Promise<{ messages: Message[]; hasMore: boolean }> {
  return request(
    api(session, `/api/threads/${id(threadId)}/messages?limit=50&before=${id(before)}`),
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
    api(session, `/api/bots/${id(botId)}/messages`),
    jsonInit(session.token, "POST", { text, threadId, sendId }),
  );
}

export async function stopTurn(session: Session, botId: string, threadId: string, turnId?: string | null): Promise<void> {
  await request(
    api(session, `/api/bots/${id(botId)}/interrupt`),
    jsonInit(session.token, "POST", { threadId, ...(turnId ? { turnId } : {}) }),
  );
}

export async function markRead(session: Session, botId: string, threadId: string): Promise<void> {
  await fetch(api(session, `/api/bots/${id(botId)}`), jsonInit(session.token, "PATCH", { unread: false, threadId })).catch(() => undefined);
}

export async function respondToCard(
  session: Session,
  threadId: string,
  requestId: string,
  response: { behavior: "allow" | "deny" | "answer"; message?: string },
): Promise<void> {
  await request(
    api(session, `/api/threads/${id(threadId)}/respond`),
    jsonInit(session.token, "POST", {
      requestId,
      ...response,
      always: false,
      rememberCommand: false,
      dismiss: false,
    }),
  );
}

export interface UploadedFile { path: string; mime: string; name?: string }

export const IMAGE_UPLOAD_MIMES = /^image\/(png|jpeg|gif|webp)$/;

export async function uploadAttachment(
  session: Session,
  file: { uri: string; mime: string; name: string },
): Promise<UploadedFile> {
  const query = IMAGE_UPLOAD_MIMES.test(file.mime)
    ? `/api/attachments?uploadId=${uuid()}`
    : `/api/files?name=${id(file.name)}&uploadId=${uuid()}`;
  const result = await uploadAsync(api(session, query), file.uri, {
    httpMethod: "POST",
    uploadType: FileSystemUploadType.BINARY_CONTENT,
    headers: { ...authHeaders(session), "content-type": file.mime },
  });
  if (result.status < 200 || result.status >= 300) {
    let message = result.body || `Upload failed (${result.status})`;
    try {
      const parsed = JSON.parse(result.body) as { error?: unknown };
      if (typeof parsed.error === "string") message = parsed.error;
    } catch {
      // not JSON
    }
    throw new ApiError(message, result.status);
  }
  const saved = JSON.parse(result.body) as UploadedFile;
  return { ...saved, name: saved.name ?? file.name };
}

export function attachmentTag(file: UploadedFile & { name: string }, image: boolean): string {
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<attached-${image ? "image" : "file"} path="${escape(file.path)}" name="${escape(file.name)}" />`;
}

export async function loadInstances(session: Session): Promise<InstanceInfo[]> {
  const result = await request<{ instances: InstanceInfo[] }>(api(session, "/api/instances"), jsonInit(session.token));
  return result.instances;
}

export async function startInstanceAuth(session: Session, instanceId: string): Promise<AuthFlow> {
  const result = await request<{ auth: AuthFlow }>(
    api(session, `/api/instances/${id(instanceId)}/auth/start`),
    jsonInit(session.token, "POST", {}),
  );
  return result.auth;
}

export async function loadInstanceAuthStatus(session: Session, instanceId: string, flowId: string): Promise<AuthFlow> {
  const result = await request<{ auth: AuthFlow }>(
    api(session, `/api/instances/${id(instanceId)}/auth/status?flowId=${id(flowId)}`),
    jsonInit(session.token),
  );
  return result.auth;
}

export async function completeInstanceAuth(session: Session, instanceId: string, flowId: string, code: string): Promise<void> {
  await request(
    api(session, `/api/instances/${id(instanceId)}/auth/complete`),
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
    api(session, `/api/threads/${id(threadId)}/messages/${id(messageId)}/file`),
    jsonInit(session.token, "POST", { path }),
  );
  if (!response.ok) throw await responseError(response);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mimeType: response.headers.get("content-type"),
  };
}

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  botId: string;
  enabled: boolean;
  nextRunAt: number | null;
  warning?: string;
  checkTrouble?: string;
  weekRuns?: { ok: number; total: number };
}

export async function loadRoutines(session: Session): Promise<Routine[]> {
  const result = await request<{ routines: Routine[] }>(api(session, "/api/routines"), jsonInit(session.token));
  return result.routines;
}

export async function setRoutineEnabled(session: Session, routineId: string, enabled: boolean): Promise<Routine> {
  const result = await request<{ routine: Routine }>(api(session, `/api/routines/${id(routineId)}`), jsonInit(session.token, "PATCH", { enabled }));
  return result.routine;
}

export async function runRoutine(session: Session, routineId: string): Promise<void> {
  await request(api(session, `/api/routines/${id(routineId)}/run`), jsonInit(session.token, "POST", {}));
}

export interface PlanWindow { available: boolean; usedPercent: number | null; resetsAt: string | null }

export interface PlanProvider {
  id: string;
  name: string;
  plan: string | null;
  ok: boolean;
  error: string | null;
  fiveHour: PlanWindow;
  weekly: PlanWindow;
}

export async function loadPlanUsage(session: Session): Promise<PlanProvider[]> {
  const result = await request<{ providers: PlanProvider[] }>(api(session, "/api/plan-usage"), jsonInit(session.token));
  return result.providers;
}

export async function loadSpend(session: Session, from: string, to: string, groupBy: "day" | "bot" | "model"): Promise<Record<string, unknown>> {
  return request(api(session, `/api/usage?from=${from}&to=${to}&groupBy=${groupBy}`), jsonInit(session.token));
}

export interface DeviceSession {
  id: string;
  label: string;
  scopes: string[];
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  email?: string;
}

export async function loadDevices(session: Session): Promise<{ sessions: DeviceSession[]; current: string | null }> {
  return request(api(session, "/api/auth/sessions"), jsonInit(session.token));
}

export async function revokeDevice(session: Session, sessionId: string): Promise<void> {
  await request(api(session, `/api/auth/sessions/${id(sessionId)}`), jsonInit(session.token, "DELETE"));
}

export async function loadTimeZone(session: Session): Promise<{ timeZone: string; adopts: boolean }> {
  return request(api(session, "/api/time-zone"), jsonInit(session.token));
}

export async function saveTimeZone(session: Session, timeZone: string): Promise<{ timeZone: string; changed: boolean }> {
  return request(api(session, "/api/time-zone"), jsonInit(session.token, "PUT", { timeZone }));
}

export async function loadSlackManagement(session: Session, botId: string): Promise<{ available: boolean; managementUrl?: string }> {
  return request(api(session, `/api/bots/${id(botId)}/slack-management`), jsonInit(session.token));
}

export async function exportThread(session: Session, threadId: string): Promise<string> {
  const response = await fetch(api(session, `/api/threads/${id(threadId)}/export?format=markdown`), jsonInit(session.token));
  if (!response.ok) throw await responseError(response);
  return response.text();
}

export async function createGroup(
  session: Session,
  body: { name?: string; memberIds: string[]; setup: { bulletin: string; defaultResponder: Responder } },
): Promise<Group> {
  const result = await request<{ group: Group }>(api(session, "/api/groups"), jsonInit(session.token, "POST", body));
  return result.group;
}

export async function patchGroup(session: Session, groupId: string, patch: Record<string, unknown>): Promise<Group> {
  const result = await request<{ group: Group }>(api(session, `/api/groups/${id(groupId)}`), jsonInit(session.token, "PATCH", patch));
  return result.group;
}

export async function completeGroupSetup(session: Session, groupId: string): Promise<Group> {
  const result = await request<{ group: Group }>(api(session, `/api/groups/${id(groupId)}/setup`), jsonInit(session.token, "PATCH", { action: "skip" }));
  return result.group;
}

export async function deleteGroup(session: Session, groupId: string): Promise<void> {
  await request(api(session, `/api/groups/${id(groupId)}`), jsonInit(session.token, "DELETE"));
}

export async function sendGroupMessage(
  session: Session,
  groupId: string,
  body: { text: string; threadId: string; sendId: string; mode?: "chat" | "goal" },
): Promise<{ ok: boolean; threadId?: string; message?: Message; queued?: boolean; queueId?: string }> {
  return request(api(session, `/api/groups/${id(groupId)}/messages`), jsonInit(session.token, "POST", body));
}

export async function readGroup(session: Session, groupId: string): Promise<void> {
  await fetch(api(session, `/api/groups/${id(groupId)}/read`), jsonInit(session.token, "POST", {})).catch(() => undefined);
}

export async function stopGroup(session: Session, groupId: string, threadId: string): Promise<void> {
  await request(api(session, `/api/groups/${id(groupId)}/interrupt`), jsonInit(session.token, "POST", { threadId }));
}

export async function holdGroupMember(session: Session, groupId: string, botId: string, held: boolean): Promise<Group> {
  const result = await request<{ group: Group }>(api(session, `/api/groups/${id(groupId)}/holds`), jsonInit(session.token, "POST", { botId, held }));
  return result.group;
}

export async function loadThreadPage(
  session: Session,
  threadId: string,
): Promise<{ messages: Message[]; hasMore: boolean; activeLeafId?: string }> {
  return request(api(session, `/api/threads/${id(threadId)}/messages?limit=50`), jsonInit(session.token));
}
