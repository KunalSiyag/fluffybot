export const SESSION_STORAGE_KEY = "dotbox.session.v1";

export interface Session {
  origin: string;
  token: string;
  serverName: string;
  sessionLabel: string;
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
}

export interface ModelSelection { instanceId: string; model: string }

export type ApprovalMode = "ask" | "edits" | "auto" | "full" | "custom";

export interface Bot {
  id: string;
  threadId: string;
  mainThreadId?: string;
  name: string;
  title: string;
  description?: string;
  color: string;
  mascotBody?: string | null;
  mascotFaceColor?: string | null;
  avatarUrl: string | null;
  avatarCrop?: string;
  defaultBot?: { person?: string };
  unread: boolean;
  busy?: boolean;
  activity?: BotActivity;
  notifications?: boolean;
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
  access: string;
  snapshot: {
    state: "available" | "unavailable";
    authenticated: boolean | null;
    chatgptPlan?: boolean;
  };
  authentication?: { method?: string; signOut?: boolean };
  models: { default: string; options: Array<unknown> };
}

export interface AuthFlow {
  phase: "waiting" | "succeeded" | "failed";
  flowId: string | null;
  authorizationUrl: string | null;
  userCode?: string;
  expiresAt: string | null;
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
  autoApplied?: boolean;
}

export type MessageAttachment =
  | { kind: "image"; path: string; mime: string; name?: string }
  | { kind: "file"; path: string; mime: string; name: string }
  | { kind: "audio"; path: string; mime: string; durationMs?: number; text?: string };

export type StepActivity = "write" | "edit" | "command" | "web" | "read" | "fetch" | "search" | "tool";

export interface LiveStep { activity: StepActivity; target: string; detail?: string }

export interface ToolCall {
  name: string;
  ok?: boolean;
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
  | { kind: "runtime"; event: RuntimeEvent }
  | { kind: "computer"; botId: string; state: "provisioning" | "waking" }
  | { kind: "ping" };
