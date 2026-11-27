import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { AgentMailError, agentMailClient, AGENTMAIL_EVENTS, agentMailMessageSchema, emailPrompt, inboxUsername, mailRefusal, replyLeak,
  senderAddress, type AgentMailClient, type AgentMailMessage } from "./agentmail.ts";
import { writeFileAtomic } from "./atomic.ts";
import { RUN_ON_BOT } from "../shared/legacy-names.ts";

const FILE = "bot-email.json";
export const EMAIL_RUNS_PER_HOUR = 20;
export const EMAIL_REPLIES_PER_DAY = 50;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;

const bindingSchema = z.object({ inboxId: z.string().min(1), address: z.string().min(3), threadId: z.string().optional(), createdAt: z.number() });
const fileSchema = z.object({ v: z.literal(1), bots: z.record(z.string(), bindingSchema) });
export type EmailBinding = z.infer<typeof bindingSchema>;

export class EmailRefusal extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

/** The socket the service listens on; a stand-in in tests. */
export interface EventSocket {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface BotEmailDeps {
  dataDir: string;
  key: () => string | undefined;
  bot: (botId: string) => { id: string; name: string } | undefined;
  /** The bot's Email chat: `current` while it still exists, else a new one. */
  emailThread: (botId: string, current: string | undefined) => string | undefined;
  enqueue: (input: { webhookId: string; webhookName: string; prompt: string; botId: string; runOn: typeof RUN_ON_BOT; deliveryId: string; receivedAt: number;
    eventSource: "email"; resultsThreadId?: string }) => void;
  /** Values that must never leave in a reply: the server's keys and saved passwords. */
  secrets: () => Iterable<string>;
  log: (line: string) => void;
  client?: (key: string) => AgentMailClient;
  socket?: (url: string) => EventSocket;
  now?: () => number;
  timers?: { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
}

const eventSchema = z.object({ type: z.literal("event"), event_type: z.string(), event_id: z.string().min(1), message: z.unknown() });

export function createBotEmail(deps: BotEmailDeps) {
  const file = join(deps.dataDir, FILE);
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? { set: (run: () => void, ms: number) => setTimeout(run, ms), clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const client = () => {
    const key = deps.key()?.trim();
    if (!key) throw new EmailRefusal("Add an AgentMail key first, under Account → AI models & keys. AgentMail's free plan gives 3 inboxes.", 412);
    return (deps.client ?? agentMailClient)(key);
  };
  let bindings = load();
  const runs = new Map<string, number[]>();
  const replies = new Map<string, number[]>();

  function load(): Record<string, EmailBinding> {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      return parsed.success ? parsed.data.bots : {};
    } catch {
      return {};
    }
  }
  function save(next: Record<string, EmailBinding>): void {
    writeFileAtomic(file, JSON.stringify({ v: 1, bots: next }), { mode: 0o600 });
    bindings = next;
  }
  const ownAddresses = () => new Set(Object.values(bindings).map((binding) => binding.address.toLowerCase()));
  const botForInbox = (inboxId: string) => Object.entries(bindings).find(([, binding]) => binding.inboxId === inboxId)?.[0];

  function within(log: Map<string, number[]>, botId: string, windowMs: number, limit: number): boolean {
    const recent = (log.get(botId) ?? []).filter((at) => at > now() - windowMs);
    if (recent.length >= limit) {
      log.set(botId, recent);
      return false;
    }
    log.set(botId, [...recent, now()]);
    return true;
  }

  let socket: EventSocket | null = null;
  let retry: unknown = null;
  let backoff = RECONNECT_MIN_MS;
  let stopped = true;

  function subscribe(): void {
    const inboxIds = Object.values(bindings).map((binding) => binding.inboxId);
    socket?.send(JSON.stringify({ type: "subscribe", inbox_ids: inboxIds, event_types: ["message.received"] }));
  }

  function connect(): void {
    if (retry !== null) { timers.clear(retry); retry = null; }
    socket?.close();
    socket = null;
    const key = deps.key()?.trim();
    if (stopped || !key || Object.keys(bindings).length === 0) return;
    const opened = (deps.socket ?? ((url) => new WebSocket(url) as unknown as EventSocket))(`${AGENTMAIL_EVENTS}?api_key=${encodeURIComponent(key)}`);
    socket = opened;
    opened.onopen = () => { backoff = RECONNECT_MIN_MS; subscribe(); };
    opened.onmessage = (event) => void onEvent(event.data);
    opened.onerror = () => undefined;
    opened.onclose = () => {
      if (socket !== opened || stopped) return;
      socket = null;
      retry = timers.set(() => { retry = null; connect(); }, backoff);
      backoff = Math.min(backoff * 2, RECONNECT_MAX_MS);
    };
  }

  async function onEvent(data: unknown): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof data === "string" ? data : String(data));
    } catch {
      return;
    }
    const event = eventSchema.safeParse(parsed);
    if (!event.success) {
      const error = z.object({ type: z.literal("error"), message: z.string() }).safeParse(parsed);
      if (error.success) deps.log(`[email] AgentMail: ${error.data.message}`);
      return;
    }
    if (event.data.event_type !== "message.received") return;
    const message = agentMailMessageSchema.safeParse(event.data.message);
    if (message.success) await receive(event.data.event_id, message.data).catch((error: unknown) => deps.log(`[email] ${error instanceof Error ? error.message : String(error)}`));
  }

  async function receive(eventId: string, incoming: AgentMailMessage): Promise<"queued" | string> {
    const botId = botForInbox(incoming.inbox_id);
    const binding = botId ? bindings[botId] : undefined;
    const bot = botId ? deps.bot(botId) : undefined;
    if (!botId || !binding || !bot) return "no bot has this inbox";
    const refusal = mailRefusal(incoming, ownAddresses());
    if (refusal) {
      deps.log(`[email] ${bot.name} ignored mail from ${senderAddress(incoming.from)}: ${refusal}`);
      return refusal;
    }
    if (!within(runs, botId, 60 * 60_000, EMAIL_RUNS_PER_HOUR)) {
      deps.log(`[email] ${bot.name} got more than ${EMAIL_RUNS_PER_HOUR} emails this hour; the rest wait in the inbox`);
      return "rate limited";
    }
    const message = incoming.body_url || (!incoming.text && !incoming.extracted_text)
      ? await client().getMessage(binding.inboxId, incoming.message_id)
      : incoming;
    const threadId = deps.emailThread(botId, binding.threadId);
    if (threadId && threadId !== binding.threadId) save({ ...bindings, [botId]: { ...binding, threadId } });
    deps.enqueue({
      webhookId: `email:${botId}`, webhookName: "Email", prompt: emailPrompt({ address: binding.address, message, receivedAt: now() }),
      botId, runOn: RUN_ON_BOT, deliveryId: eventId, receivedAt: now(), eventSource: "email", ...(threadId ? { resultsThreadId: threadId } : {}),
    });
    return "queued";
  }

  return {
    start(): void {
      stopped = false;
      connect();
    },
    stop(): void {
      stopped = true;
      connect();
    },
    /** The AgentMail key was saved or removed. */
    keyChanged(): void {
      connect();
    },
    address(botId: string): string | null {
      return bindings[botId]?.address ?? null;
    },
    has(botId: string): boolean {
      return Boolean(bindings[botId]);
    },
    async enable(botId: string): Promise<string> {
      const existing = bindings[botId];
      if (existing) return existing.address;
      const bot = deps.bot(botId);
      if (!bot) throw new EmailRefusal("That bot no longer exists.", 404);
      const mail = client();
      let made: { inboxId: string; address: string };
      try {
        made = await mail.createInbox({ username: inboxUsername(bot.name, randomBytes(2).toString("hex")), displayName: bot.name });
      } catch (error) {
        if (!(error instanceof AgentMailError) || error.status === 401 || error.status === 403 || error.status === 429) throw error;
        made = await mail.createInbox({ displayName: bot.name });
      }
      save({ ...bindings, [botId]: { inboxId: made.inboxId, address: made.address, createdAt: now() } });
      connect();
      return made.address;
    },
    async disable(botId: string): Promise<void> {
      const binding = bindings[botId];
      if (!binding) return;
      await client().deleteInbox(binding.inboxId);
      const { [botId]: _gone, ...rest } = bindings;
      save(rest);
      connect();
    },
    /** A bot was deleted: its inbox goes too, best effort. */
    forget(botId: string): void {
      const binding = bindings[botId];
      if (!binding) return;
      const { [botId]: _gone, ...rest } = bindings;
      save(rest);
      connect();
      try {
        void client().deleteInbox(binding.inboxId).catch(() => undefined);
      } catch {
        // No key: the inbox stays in the person's AgentMail account.
      }
    },
    async reply(botId: string, messageId: string, text: string): Promise<{ to: string }> {
      const binding = bindings[botId];
      if (!binding) throw new EmailRefusal("You have no email address. The person can give you one on your page in the FluffyBot app.");
      const body = text.trim();
      if (!body) throw new EmailRefusal("The reply is empty.", 400);
      if (body.length > 20_000) throw new EmailRefusal("The reply is too long; keep it under 20,000 characters.", 400);
      if (replyLeak(body, deps.secrets())) throw new EmailRefusal("Not sent: the reply contains a saved password or key. Remove it and never send secrets by email.", 403);
      const mail = client();
      const original = await mail.getMessage(binding.inboxId, messageId).catch((error: unknown) => {
        if (error instanceof AgentMailError && error.status === 404) throw new EmailRefusal("No email with that Message ID is in your inbox.", 404);
        throw error;
      });
      if (original.inbox_id !== binding.inboxId) throw new EmailRefusal("No email with that Message ID is in your inbox.", 404);
      const refusal = mailRefusal(original, ownAddresses());
      if (refusal) throw new EmailRefusal(`Not sent: that email cannot be answered (${refusal}).`, 403);
      if (!within(replies, botId, 24 * 60 * 60_000, EMAIL_REPLIES_PER_DAY)) {
        throw new EmailRefusal(`Not sent: you have sent ${EMAIL_REPLIES_PER_DAY} replies today, the most a bot sends in a day.`, 429);
      }
      // Security: to the address the sender's domain vouched for, never a Reply-To the email itself names.
      const to = senderAddress(original.from);
      await mail.reply(binding.inboxId, original.message_id, { to, text: body });
      return { to };
    },
    receive,
    onEvent,
  };
}

export type BotEmail = ReturnType<typeof createBotEmail>;
