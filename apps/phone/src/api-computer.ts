import { ApiError, jsonInit, randomId, responseError } from "./api";
import type { Bot, Session } from "./types";

const id = encodeURIComponent;

export interface BoxInfo {
  boxId: string;
  state: string;
  desktopAvailable: boolean | null;
}

export interface ComputerStatusResponse {
  surface?: string;
  backend?: "box" | "vps";
  configured?: boolean;
  box?: BoxInfo | null;
  teamComputer?: { id: string; name: string };
  problem?: string | null;
  container?: "running" | "stopped" | "missing";
  ready?: boolean;
  desktopReady?: boolean;
}

export interface ControlSnapshot {
  held: boolean;
  helpReason: string | null;
  heldSinceMs: number | null;
  owned?: boolean;
  acquired?: boolean;
  released?: boolean;
}

export interface ComputerFrame {
  png: string;
  format: "jpeg" | "png";
}

export type ControlAction = "take" | "release" | "check";

async function request<T>(url: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, signal ? { ...init, signal } : init);
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

function botPath(session: Session, botId: string, suffix = ""): string {
  return `${session.origin}/api/bots/${id(botId)}/computer${suffix}`;
}

function threadPath(session: Session, bot: Bot, suffix = ""): string {
  return `${botPath(session, bot.id, suffix)}?threadId=${id(bot.threadId)}`;
}

export function loadComputerStatus(session: Session, bot: Bot, signal?: AbortSignal): Promise<ComputerStatusResponse> {
  return request(threadPath(session, bot), jsonInit(session.token), signal);
}

export function changeControl(session: Session, botId: string, action: ControlAction, controlLeaseId?: string): Promise<ControlSnapshot> {
  return request(botPath(session, botId, "/control"), jsonInit(session.token, "POST", { action, ...(controlLeaseId ? { controlLeaseId } : {}) }));
}

export function loadControl(session: Session, botId: string): Promise<ControlSnapshot> {
  return request(botPath(session, botId, "/control"), jsonInit(session.token));
}

export function newControlLeaseId(): string {
  return randomId(40);
}

export function joinComputer(session: Session, bot: Bot, signal?: AbortSignal): Promise<{ state?: string }> {
  return request(threadPath(session, bot, "/join"), jsonInit(session.token, "POST", {}), signal);
}

export function provisionComputer(session: Session, botId: string, signal?: AbortSignal): Promise<{ state?: string }> {
  return request(botPath(session, botId, "/provision"), jsonInit(session.token, "POST", {}), signal);
}

export function sleepComputer(session: Session, botId: string): Promise<{ ok?: boolean }> {
  return request(botPath(session, botId, "/sleep"), jsonInit(session.token, "POST", {}));
}

export function computerScreenshot(session: Session, bot: Bot, signal?: AbortSignal): Promise<ComputerFrame> {
  return request(threadPath(session, bot, "/screenshot"), jsonInit(session.token, "POST", {}), signal);
}

export function closeComputerViewer(session: Session, botId: string): Promise<void> {
  return fetch(botPath(session, botId, "/viewer-close"), jsonInit(session.token, "POST", {})).then(() => undefined, () => undefined);
}

export async function viewerPassword(session: Session, target: string, signal?: AbortSignal): Promise<string> {
  const result = await request<{ password?: string | null }>(`${session.origin}/api/desktop-viewer/${target}`, jsonInit(session.token), signal);
  return typeof result.password === "string" ? result.password : "";
}

export function viewerSocketUrl(session: Session, target: string): string {
  return `${session.origin.replace(/^http/i, "ws")}/api/desktop-viewer/${target}/websockify`;
}

export function isForbidden(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 403;
}
