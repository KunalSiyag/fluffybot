export interface Session {
  origin: string;
  token: string;
  serverName: string;
  sessionLabel: string;
  /** A pairing code's sign-in stays on its server; the saved GMI key never moves it to the key's FluffyBot. */
  signedInWith?: "gmi-key" | "code";
}

export type BotActivity = "working" | "waiting-on-you" | "idle" | "no-signal" | "dead" | "parked.computer";

export interface Task {
  threadId: string;
  title: string;
  unread?: boolean;
  busy?: boolean;
  activity?: BotActivity;
  turnStartedAt?: number;
  archivedAt?: number;
  routineRunId?: string;
  updatedAt?: number;
  modelSelection?: ModelSelection;
  followsBotModel?: boolean;
}

export interface ModelSelection { instanceId: string; model: string }

export type ApprovalMode = "ask" | "edits" | "auto" | "full" | "custom";

export interface Bot {
  id: string;
  threadId: string;
  mainThreadId?: string;
  name: string;
  /** A short role shown next to the name. */
  title: string;
  description?: string;
  /** The bot's instructions: in its context on every turn, and refined by the bot itself as it learns. */
  soul?: string;
  color: string;
  mascotBody?: string | null;
  mascotFaceColor?: string | null;
  avatarUrl: string | null;
  avatarCrop?: string;
  defaultBot?: { person?: string };
  sidebarHidden?: boolean;
  unread: boolean;
  busy?: boolean;
  activity?: BotActivity;
  notifications?: boolean;
  fallbackOnFailure?: boolean;
  pinned?: boolean;
  hidden?: boolean;
  chiefOfStaff?: boolean;
  section?: string;
  computer?: string;
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
  modelSelection?: ModelSelection;
  tasks?: Task[];
  messages?: Message[];
  activeLeafId?: string;
  hasMore?: boolean;
  createdAt?: number;
}

export interface InstanceInfo {
  instanceId: string;
  driverKind: string;
  displayName: string;
  access?: "subscription" | "custom" | "api";
  snapshot: {
    state: "available" | "unavailable";
    reason?: string;
    authenticated?: boolean;
    authenticationUnavailableReason?: string;
    account?: { email?: string; organization?: string; method?: "login" | "api-key" };
    billing?: "metered" | "subscription";
    chatgptPlan?: boolean;
    version?: string | null;
  };
  authentication?: { method: "device-code" | "paste-code" | "browser" | "browser-pkce"; signOut?: boolean };
  models: {
    default: string;
    options: Array<{
      id: string;
      label: string;
      custom?: boolean;
      loaded?: boolean;
      provider?: string;
      variants?: Array<{ id: string; label: string }>;
      orgBlocked?: true;
    }>;
  };
  capabilities?: { effortLevels?: Array<"none" | "low" | "medium" | "high" | "xhigh" | "max"> };
  install?: {
    docsUrl?: string;
    signInCommand?: string;
    settings?: "connections";
    managed?: { label: string; downloadBytes: number };
    server?: { package?: string; standalone?: { version: string; downloadBytes: number } };
  };
  readOnly?: boolean;
  cli?: string;
}

export interface AuthFlow {
  phase: "waiting" | "succeeded" | "failed" | "expired" | "cancelled";
  flowId: string | null;
  authorizationUrl: string | null;
  userCode?: string;
  expiresAt: string | null;
  message?: string;
}

export interface OptionCard {
  title?: string;
  subtitle?: string;
  options?: string[];
  requestId?: string;
  requestType?: "permission" | "question";
  answered?: string | boolean | { answer?: string } | null;
  answeredText?: string;
  dismissed?: boolean;
  expired?: boolean;
  stopped?: boolean;
  tool?: string;
  allowKey?: string;
  fixedOptions?: boolean;
  /** The change applied without waiting for an answer. */
  autoApplied?: boolean;
  undone?: boolean;
  /** A change a bot made to a profile (shared/profile-request.ts); `undo` is present while it can be undone. */
  profileRequest?: {
    targetName?: string;
    reason?: string;
    changes?: { name?: string; title?: string; description?: string; soul?: string };
    undo?: { appliedRevision: string };
  };
}

export type MessageAttachment =
  | { kind: "image"; path: string; mime: string; name?: string }
  | { kind: "file"; path: string; mime: string; name: string }
  | { kind: "audio"; path: string; mime: string; durationMs?: number; text?: string };

export type StepActivity = "write" | "edit" | "command" | "web" | "read" | "fetch" | "search" | "tool";

export interface LiveStep { activity: StepActivity; target: string; detail?: string }

export interface TurnRecovery {
  kind: "model" | "safe-request" | "tools" | "context" | "restart";
  keep?: { instanceId: string; model: string };
}

export interface ToolCall {
  name: string;
  ok?: boolean;
  recovery?: TurnRecovery;
  spoken?: string;
  summary?: string;
  input?: string;
  output?: string;
  clipped?: boolean;
  step?: LiveStep;
  label?: string;
  itemId?: string;
}

export interface Message {
  id: string;
  role: "bot" | "user";
  kind: string;
  text?: string;
  card?: OptionCard;
  tool?: ToolCall;
  attachments?: MessageAttachment[];
  digest?: { files?: { added: string[]; changed: string[]; deleted: string[] } };
  at?: string | number;
  parentId?: string;
  turnId?: string;
  turnTerminal?: boolean;
  turnCompletedAt?: number;
  steered?: boolean;
  hasImage?: boolean;
  sendId?: string;
  from?: { botId: string; name: string; color: string };
  sender?: { name: string; id?: string };
  channelMode?: "chat" | "goal";
  queueId?: string;
  goalRun?: GoalRun;
  connector?: ConnectorCardData;
  secret?: SecretCardData;
  signIn?: SignInCardData;
}

/** A Composio app, or ("mcp") an MCP server, the bot needs signed in. */
export interface ConnectorCardData {
  source?: "composio" | "mcp";
  slug: string;
  label: string;
  description: string;
  status: "required" | "authorizing" | "connected" | "failed";
  error?: string;
  dismissed?: boolean;
  superseded?: boolean;
  resumed?: boolean;
  stopped?: boolean;
}

/** A key the bot asks for; target "customSecret" is one the bot named, saved only for it. */
export interface SecretCardData {
  target: string;
  label: string;
  description: string;
  placeholder: string;
  helpUrl: string;
  reason?: string;
  provided?: boolean;
  dismissed?: boolean;
  superseded?: boolean;
  resumed?: boolean;
  stopped?: boolean;
  error?: string;
}

/** The bot asks the person to sign in to a site in the place it works. */
export interface SignInCardData {
  url: string;
  site: string;
  reason?: string;
  place: string;
  done?: boolean;
  answeredInChat?: boolean;
  cancelled?: boolean;
  superseded?: boolean;
  resumed?: boolean;
  stopped?: boolean;
  error?: string;
}

export interface GoalRun {
  runId: string;
  goal: string;
  status: "working" | "completed" | "needs-input" | "blocked" | "limit-reached" | "paused" | "stopped" | "failed";
  coordinatorBotId: string;
  coordinatorName: string;
  turnCount: number;
  maxTurns: number;
  detail?: string;
  startedAt: number;
  finishedAt?: number;
}

export type Responder =
  | { kind: "member"; botId: string }
  | { kind: "everyone" }
  | { kind: "mentions" }
  | { kind: "auto"; fallbackBotId?: string };

export interface GroupTask {
  threadId: string;
  title: string;
  createdAt: number;
  updatedAt?: number;
  working?: boolean;
  busyBotId?: string | null;
}

export interface Group {
  id: string;
  threadId: string;
  tasks?: GroupTask[];
  name: string;
  memberIds: string[];
  defaultResponder: Responder;
  bulletin: string;
  description?: string | null;
  unread: boolean;
  createdAt: number;
  dm?: boolean;
  section?: string;
  busyBotId?: string | null;
  turnStartedAt?: number;
  working: boolean;
  setupCompletedAt?: number | null;
  setupSkippedAt?: number | null;
  holds?: Record<string, { at: number }>;
  queue?: Array<{ botId: string; threadId: string; state: "running" | "queued"; position: number; of: number; waitingForBotId?: string }>;
  messages?: Message[];
  hasMore?: boolean;
  activeLeafId?: string;
}

export interface PairResponse {
  token: string;
  session: { id: string; label: string; scopes: string[] };
  environment: { label: string; capabilities?: Record<string, unknown> };
}

export interface TurnProgress {
  type: "turn.progress";
  activity: StepActivity;
  tool?: string;
  file?: string;
  bytes?: number;
  itemId?: string;
  target?: string;
  detail?: string;
  tail?: string[];
}

export type RuntimeEvent = {
  eventId: string;
  threadId: string;
  createdAt: string;
  turnId?: string;
  itemId?: string;
} & (
  | { type: "turn.started" }
  | { type: "turn.completed"; ok: boolean }
  | { type: "cap.exhausted" }
  | { type: "session.exited" }
  | { type: "content.delta"; streamKind: "assistant_text" | "reasoning_text"; delta: string }
  | { type: "item.started"; itemType: "tool" | "reasoning"; title?: string; summary?: string; step?: LiveStep }
  | { type: "item.completed"; itemType: "tool"; ok: boolean }
  | { type: "item.completed"; itemType: "assistant_text"; text: string }
  | TurnProgress
  | { type: "request.opened" }
  | { type: "runtime.error"; message: string }
  | { type: "other" }
);

export type RealtimeFrame =
  | { kind: "hello"; cursor: string; resumed: boolean }
  | { kind: "message" | "message.patch"; threadId: string; message: Message }
  | { kind: "thread"; threadId: string; activeLeafId: string }
  | { kind: "bot"; bot: Bot }
  | { kind: "bot.deleted"; botId: string }
  | { kind: "bots.order"; botIds: string[] }
  | { kind: "group"; group: Group }
  | { kind: "group.deleted"; groupId: string }
  | { kind: "runtime"; event: RuntimeEvent }
  | { kind: "computer"; botId: string; state: "provisioning" | "waking" }
  | { kind: "ping" };
