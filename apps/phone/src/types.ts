export const SESSION_STORAGE_KEY = "dotbox.session.v1";

export interface Session {
  origin: string;
  token: string;
  serverName: string;
  sessionLabel: string;
}

export interface Bot {
  id: string;
  threadId: string;
  name: string;
  title: string;
  color?: string;
  avatarUrl: string | null;
  unread: boolean;
  busy?: boolean;
  modelSelection?: { instanceId: string; model: string };
  tasks?: Array<{ threadId: string; title: string; unread: boolean; busy?: boolean }>;
  messages?: Message[];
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
  requestId: string;
  requestType: "permission" | "question";
  answered?: string | boolean | { answer?: string } | null;
  dismissed?: boolean;
  expired?: boolean;
  tool?: string;
  allowKey?: boolean;
}

export interface MessageAttachment {
  kind: "image" | "file" | "audio";
  path: string;
  mime: string;
  name?: string;
}

export interface Message {
  id: string;
  role: "bot" | "user";
  kind: string;
  text?: string;
  card?: OptionCard;
  attachments?: MessageAttachment[];
  digest?: { files?: { added: string[]; changed: string[]; deleted: string[] } };
  at?: string | number;
}

export interface PairResponse {
  token: string;
  session: { id: string; label: string; scopes: string[] };
  environment: { label: string; capabilities?: Record<string, unknown> };
}

export type RealtimeFrame =
  | { kind: "hello"; cursor: string; resumed: boolean }
  | { kind: "message" | "message.patch"; threadId: string; message: Message }
  | { kind: "thread"; threadId: string; activeLeafId: string }
  | { kind: "bot"; bot: Bot }
  | { kind: "bot.deleted"; botId: string }
  | { kind: "ping" };
