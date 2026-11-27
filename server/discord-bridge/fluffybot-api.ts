// The slice of the FluffyBot HTTP API the Discord bridge uses. Every route here is in CLIENT_ALLOW (server/request-auth.ts),
// so the bridge runs with a `pair --client` token: it can chat, read and answer cards, never change settings.
import type { WireBot, WireMessage } from "../../shared/wire.ts";

export class FluffyBotApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ThreadPage {
  messages: WireMessage[];
  activeLeafId: string | null;
}

export interface CardAnswer {
  requestId: string;
  behavior: "allow" | "deny" | "answer";
  message?: string;
}

/** What the bridge needs from a FluffyBot server. The relay is written against this, so tests use a fake. */
export interface FluffyBotApi {
  bots(): Promise<WireBot[]>;
  createTask(botId: string, title: string): Promise<{ threadId: string }>;
  send(botId: string, threadId: string, text: string, sendId: string): Promise<WireMessage | undefined>;
  messages(threadId: string, limit?: number): Promise<ThreadPage>;
  respond(threadId: string, answer: CardAnswer): Promise<void>;
  interrupt(botId: string, threadId: string): Promise<void>;
  image(threadId: string, messageId: string): Promise<{ bytes: Buffer; mime: string } | null>;
  /** An attachment by the /api/attachments/<name> path a message carries. */
  attachment(path: string): Promise<{ bytes: Buffer; mime: string } | null>;
  /** Mint a one-time web sign-in code. Sent WITHOUT the bridge token on purpose: bearer auth takes
   * precedence over owner loopback trust, and the client-scoped bridge token would be refused. Only a
   * same-host server in owner loopback trust (the deployment the bridge runs in) answers this. */
  mintPairingCode(label: string): Promise<{ code: string; expiresAt: number; url: string | null }>;
}

export function httpFluffyBotApi(baseUrl: string, token: string | undefined, fetcher: typeof fetch = fetch): FluffyBotApi {
  const call = async (path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    return fetcher(`${baseUrl}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  };
  const json = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await call(path, init);
    const text = await res.text();
    let body: any = undefined;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (!res.ok) throw new FluffyBotApiError(res.status, typeof body?.error === "string" ? body.error : `FluffyBot answered ${res.status}`);
    return body as T;
  };
  const post = <T>(path: string, body: unknown) => json<T>(path, { method: "POST", body: JSON.stringify(body) });
  const id = (value: string) => encodeURIComponent(value);
  return {
    async bots() {
      const body = await json<WireBot[] | { bots: WireBot[] }>("/api/bots");
      return Array.isArray(body) ? body : body.bots ?? [];
    },
    async createTask(botId, title) {
      // Ask: a person must approve every tool call a remote message causes, whatever the bot's own default.
      const body = await post<{ task: { threadId: string } }>(`/api/bots/${id(botId)}/tasks`, { title, select: false, approvalMode: "ask" });
      return { threadId: body.task.threadId };
    },
    async send(botId, threadId, text, sendId) {
      const body = await post<{ message?: WireMessage }>(`/api/bots/${id(botId)}/messages`, { text, threadId, sendId });
      return body?.message;
    },
    async messages(threadId, limit = 60) {
      const body = await json<{ messages?: WireMessage[]; activeLeafId?: string | null }>(`/api/threads/${id(threadId)}/messages?limit=${limit}`);
      return { messages: body.messages ?? [], activeLeafId: body.activeLeafId ?? null };
    },
    async respond(threadId, answer) {
      await post(`/api/threads/${id(threadId)}/respond`, answer);
    },
    async interrupt(botId, threadId) {
      await post(`/api/bots/${id(botId)}/interrupt`, { threadId });
    },
    async image(threadId, messageId) {
      const res = await call(`/api/threads/${id(threadId)}/messages/${id(messageId)}/image`);
      if (res.status === 404) return null;
      if (!res.ok) throw new FluffyBotApiError(res.status, `FluffyBot answered ${res.status}`);
      return { bytes: Buffer.from(await res.arrayBuffer()), mime: res.headers.get("content-type") ?? "image/png" };
    },
    async mintPairingCode(label) {
      const res = await fetcher(`${baseUrl}/api/auth/pairing`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json().catch(() => undefined)) as
        | { code?: string; expiresAt?: number; url?: string | null; error?: string }
        | undefined;
      if (!res.ok || typeof body?.code !== "string" || typeof body.expiresAt !== "number") {
        throw new FluffyBotApiError(res.status, typeof body?.error === "string" ? body.error : `FluffyBot answered ${res.status}`);
      }
      return { code: body.code, expiresAt: body.expiresAt, url: typeof body.url === "string" ? body.url : null };
    },
    async attachment(path) {
      // Only the server's own attachment route: a message cannot point the bridge at another URL.
      if (!/^\/api\/attachments\/[\w.-]+$/.test(path)) return null;
      const res = await call(path);
      if (res.status === 404) return null;
      if (!res.ok) throw new FluffyBotApiError(res.status, `FluffyBot answered ${res.status}`);
      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > 8 * 1024 * 1024) return null;
      return { bytes: Buffer.from(await res.arrayBuffer()), mime: res.headers.get("content-type") ?? "application/octet-stream" };
    },
  };
}

/** One `GET /api/bots` per `ttlMs` however many requests are being followed: followers poll it for busy state. */
export function withBotsCache(api: FluffyBotApi, ttlMs: number, now: () => number = Date.now): FluffyBotApi {
  let cached: { at: number; bots: Promise<WireBot[]> } | undefined;
  return {
    ...api,
    bots() {
      if (!cached || now() - cached.at >= ttlMs) {
        const bots = api.bots();
        cached = { at: now(), bots };
        bots.catch(() => {
          if (cached?.bots === bots) cached = undefined;
        });
      }
      return cached.bots;
    },
  };
}
