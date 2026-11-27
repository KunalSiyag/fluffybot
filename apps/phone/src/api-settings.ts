import { jsonInit, responseError, type Routine } from "./api";
import type { Session } from "./types";

async function call<T>(session: Session, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${session.origin}${path}`, jsonInit(session.token, method, body));
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

const id = encodeURIComponent;

export type UsageGroupBy = "bot" | "model" | "day" | "engine";

export interface UsageGroup {
  key: string;
  label: string;
  turns: number;
  input: number;
  output: number;
  cachedInput: number;
  costUsd: number | null;
  estimatedUsd: number | null;
  unpriced: number;
  billableUsd: number | null;
}

export interface UsageBudget {
  month: string;
  monthlyUsd: number;
  spentUsd: number;
  percent: number;
  warnAtPercent: number;
  warn: boolean;
  exceeded: boolean;
}

export interface UsageReport {
  from: string;
  to: string;
  groupBy: UsageGroupBy;
  groups: UsageGroup[];
  total: UsageGroup;
  budget: UsageBudget | null;
  billing: { currency: string } | null;
}

export async function loadUsage(session: Session, groupBy: UsageGroupBy): Promise<UsageReport> {
  return call(session, `/api/usage?groupBy=${groupBy}`);
}

export interface PlanWindow {
  available: boolean;
  remainingPercent: number | null;
  usedPercent: number | null;
  resetsAt: string | null;
}

export interface PlanExtra {
  label: string;
  remainingPercent: number;
  usedPercent: number;
  resetsAt: string | null;
}

export interface PlanRow {
  id: string;
  name: string;
  driver: string;
  plan: string | null;
  ok: boolean;
  error: string | null;
  fiveHour: PlanWindow;
  weekly: PlanWindow;
  extra: PlanExtra[];
}

export async function loadPlans(session: Session): Promise<PlanRow[]> {
  const result = await call<{ providers: PlanRow[] }>(session, "/api/plan-usage");
  return result.providers;
}

export interface PairingCode {
  id: string;
  code: string;
  expiresAt: number;
  url: string | null;
  serverName: string;
  hint?: string | null;
}

export async function createPairing(session: Session): Promise<PairingCode> {
  const opened = await call<PairingCode>(session, "/api/auth/pairing", "POST", { label: "FluffyBot phone", scopes: ["admin", "client"] });
  return { id: opened.id, code: opened.code, expiresAt: opened.expiresAt, url: opened.url, serverName: opened.serverName, hint: opened.hint ?? null };
}

export async function cancelPairing(session: Session, pairingId: string): Promise<void> {
  await call(session, `/api/auth/pairing/${id(pairingId)}`, "DELETE");
}

export interface AppCard {
  slug: string;
  label: string;
  blurb: string;
  logo: string | null;
  noAuth?: boolean;
  domain: string | null;
  categories?: string[];
}

export type AppSetup = "ready" | "needs-setup" | "service-unavailable";

export interface AppCatalog {
  configured: boolean;
  mode: "managed" | "self-hosted" | "unavailable";
  setup: AppSetup;
  source: "api" | "curated";
  cards: AppCard[];
}

export interface AppConnection {
  connected: boolean;
  pending: boolean;
  status: string;
  accounts: Array<{ id: string; alias?: string; status: string }>;
}

export interface ConnectedApps {
  configured: boolean;
  credentialStore: "ok" | "unavailable";
  inventoryComplete?: boolean;
  services: Record<string, AppConnection>;
}

export async function loadAppCatalog(session: Session): Promise<AppCatalog> {
  return call(session, "/api/connectors/catalog");
}

export async function loadConnectedApps(session: Session): Promise<ConnectedApps> {
  return call(session, "/api/connectors/connected");
}

export async function authorizeApp(session: Session, slug: string): Promise<string> {
  const started = await call<{ url: string }>(session, `/api/connectors/${id(slug)}/authorize`, "POST", {});
  return started.url;
}

export async function disconnectApp(session: Session, slug: string): Promise<void> {
  await call(session, `/api/connectors/${id(slug)}`, "DELETE");
}

export interface PluginServer {
  name: string;
  enabled: boolean;
  url?: string;
  command?: string;
  bot?: string;
  runsOn?: string;
  managedBy?: string;
  scope?: "person" | "team";
  offFor?: string[];
}

export async function loadPlugins(session: Session): Promise<PluginServer[]> {
  const result = await call<{ servers: PluginServer[] }>(session, "/api/mcp/servers");
  return result.servers;
}

export async function setPluginEnabled(session: Session, name: string, enabled: boolean): Promise<PluginServer[]> {
  const result = await call<{ servers: PluginServer[] }>(session, `/api/mcp/servers/${id(name)}`, "PATCH", { enabled });
  return result.servers;
}

export type LoginBots = "all" | string[];

export interface SavedLogin {
  id: string;
  site: string;
  hosts: string[];
  exactHost: boolean;
  username: string;
  hasTotp: boolean;
  source: "card" | "settings" | "1password";
  bots: LoginBots;
  createdAt: number;
  lastUsedAt?: number;
}

export interface OnePasswordStatus {
  connected: boolean;
  items?: number;
  error?: string;
}

export interface NewLogin {
  site: string;
  username: string;
  password: string;
  totp?: string;
  bots: LoginBots;
}

export async function loadLogins(session: Session): Promise<{ logins: SavedLogin[]; onePassword: OnePasswordStatus }> {
  return call(session, "/api/logins");
}

export async function createLogin(session: Session, login: NewLogin): Promise<SavedLogin> {
  const result = await call<{ login: SavedLogin }>(session, "/api/logins", "POST", login);
  return result.login;
}

export async function deleteLogin(session: Session, loginId: string): Promise<void> {
  await call(session, `/api/logins/${id(loginId)}`, "DELETE");
}

export interface CloudComputer {
  boxId: string;
  name: string;
  state: string;
  ownerBotId: string | null;
  ownerName: string | null;
  orphaned: boolean;
  inUse: boolean;
}

export interface CloudComputerInventory {
  configured: boolean;
  available: boolean;
  problem: string | null;
  credentialRejected?: boolean;
  instances: CloudComputer[];
}

export async function loadCloudComputers(session: Session): Promise<CloudComputerInventory> {
  return call(session, "/api/computers/boxes");
}

export async function loadComputerCounts(session: Session): Promise<{ cloudComputers: number | null; teamComputers: number }> {
  return call(session, "/api/computers/usage");
}

export async function sleepCloudComputer(session: Session, boxId: string): Promise<void> {
  await call(session, `/api/computers/boxes/${id(boxId)}/sleep`, "POST", {});
}

export type RoutineSchedule =
  | { type: "cron"; expression: string; timeZone: string }
  | { type: "limit_reset"; engine: string; repeat: "once" | "every_reset"; at: number | null }
  | { type: "once"; at: number }
  | { type: "daily"; time: string; weekdays: number[] }
  | {
    type: "interval";
    everyMinutes: number;
    anchorAt: number;
    weekdays?: number[];
    window?: { start: string; end: string };
    endsAt?: number;
  };

export type RoutineHoldCause = "plan_cancelled" | "no_engine" | "no_connections";

export interface RoutineDetail extends Routine {
  schedule: RoutineSchedule;
  heldFor?: RoutineHoldCause;
}

export type RoutineRunStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "missed";

export interface RoutineRunSummary {
  id: string;
  routineId: string;
  botId: string;
  status: RoutineRunStatus;
  scheduledFor: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  createdAt: number;
}

export async function loadRoutineBoard(session: Session): Promise<{ routines: RoutineDetail[]; runs: RoutineRunSummary[] }> {
  return call(session, "/api/routines");
}

export async function setRoutineOn(session: Session, routineId: string, enabled: boolean): Promise<RoutineDetail> {
  const result = await call<{ routine: RoutineDetail }>(session, `/api/routines/${id(routineId)}`, "PATCH", { enabled });
  return result.routine;
}

export interface CommandRule {
  id: string;
  command: string;
  cwd: string;
  providerInstanceId: string;
}

export interface CommandAllowlist {
  rules: CommandRule[];
  context: { providerInstanceId: string; cwd: string | null };
  supported: boolean;
}

export async function loadCommandAllowlist(session: Session, botId: string): Promise<CommandAllowlist> {
  return call(session, `/api/bots/${id(botId)}/command-allowlist`);
}

export async function removeCommandRule(session: Session, botId: string, ruleId: string): Promise<CommandAllowlist> {
  return call(session, `/api/bots/${id(botId)}/command-allowlist/${id(ruleId)}`, "DELETE");
}
