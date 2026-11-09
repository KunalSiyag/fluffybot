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
  avatarUrl: string | null;
  unread: boolean;
  busy?: boolean;
  tasks?: Array<{ threadId: string; title: string; unread: boolean; busy?: boolean }>;
  messages?: Message[];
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

export interface Message {
  id: string;
  role: "bot" | "user";
  kind: string;
  text?: string;
  card?: OptionCard;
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
