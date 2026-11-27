// Platform-neutral core of the bridge: send one message into a FluffyBot conversation, then follow that request until it
// settles, reporting progress, cards that need a person, the reply and the last screen the bot saw. Discord is one
// Sink; tests use a fake Sink and a fake FluffyBotApi.
import { liveCardKind, type LiveCardKind } from "../../shared/live-approval.ts";
import type { WireMessage } from "../../shared/wire.ts";
import type { FluffyBotApi } from "./fluffybot-api.ts";
import type { ComputerMode } from "./state.ts";

export interface PendingCard {
  threadId: string;
  requestId: string;
  kind: LiveCardKind;
  title: string;
  subtitle: string;
  options: string[];
  tool?: string;
}

export interface Picture {
  name: string;
  bytes: Buffer;
  mime: string;
}

export interface Progress {
  phase: "queued" | "working" | "waiting";
  /** The latest step the bot took, in a few words. */
  step?: string;
  steps: number;
  elapsedMs: number;
}

export type Outcome = "done" | "failed" | "stopped" | "timeout";

export interface Sink {
  progress(progress: Progress): Promise<void>;
  card(card: PendingCard): Promise<void>;
  reply(text: string, pictures: Picture[]): Promise<void>;
  finished(outcome: Outcome, note?: string): Promise<void>;
}

export interface FollowOptions {
  pollMs: number;
  followMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

/** The control-mode marker the server reads from the message that starts a turn (see server/desktop-tools.ts). */
export const DESKTOP_MARKER = "!desktop";

/** A person's words as the bot receives them: a thread in desktop mode asks for the accessibility tools explicitly. */
export function outgoingText(text: string, mode: ComputerMode): string {
  const trimmed = text.trim();
  if (mode !== "desktop" || trimmed.toLowerCase().startsWith(DESKTOP_MARKER)) return trimmed;
  return `${DESKTOP_MARKER} ${trimmed}`;
}

/** A Discord snowflake (or any id) as a FluffyBot sendId: the same Discord message never sends twice. */
export function sendIdFor(source: string): string {
  const id = `discord-${source}`.replace(/[^A-Za-z0-9_-]/g, "-");
  return id.length >= 16 ? id.slice(0, 80) : id.padEnd(16, "0");
}

const ended = (message: WireMessage) => message.role === "bot" && message.kind === "text" && message.turnTerminal === true;

function stepOf(message: WireMessage): string | undefined {
  if (message.kind !== "activity") return undefined;
  const tool = (message as { tool?: { name?: string; label?: string } }).tool;
  const words = tool?.label || message.text || tool?.name;
  return words ? words.replace(/\s+/g, " ").trim().slice(0, 120) : undefined;
}

function cardOf(threadId: string, message: WireMessage): PendingCard | null {
  const card = message.card;
  const kind = liveCardKind(card);
  if (!card?.requestId || !kind) return null;
  return {
    threadId,
    requestId: card.requestId,
    kind,
    title: card.title,
    subtitle: card.subtitle,
    options: card.options ?? [],
    ...(card.tool ? { tool: card.tool } : {}),
  };
}

/** The messages that belong to the request sent with `sendId`: from it up to the next thing a person typed. Once the
 * request has been seen, a page that no longer reaches back to it (a long turn) is all newer than it. */
export function requestWindow(messages: readonly WireMessage[], sendId: string, seen = false): WireMessage[] | null {
  const start = messages.findIndex((message) => message.sendId === sendId && message.role === "user");
  if (start === -1 && !seen) return null;
  const rest = messages.slice(start + 1);
  const next = rest.findIndex((message) => message.role === "user" && !message.steered && !message.peerAsk);
  return next === -1 ? rest : rest.slice(0, next);
}

async function threadBusy(api: FluffyBotApi, botId: string, threadId: string): Promise<boolean> {
  const bot = (await api.bots()).find((candidate) => candidate.id === botId);
  const task = bot?.tasks?.find((candidate) => candidate.threadId === threadId) as { busy?: boolean } | undefined;
  return Boolean(task?.busy);
}

/** Follows one request to its end. Returns how it ended; every report has already gone to the sink. */
export async function followRequest(
  api: FluffyBotApi,
  request: { botId: string; threadId: string; sendId: string },
  sink: Sink,
  options: FollowOptions,
): Promise<Outcome> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();
  const shownCards = new Set<string>();
  const sentTexts = new Set<string>();
  let lastProgress = "";
  let lastScreen: WireMessage | undefined;
  let quietPolls = 0;
  let seen = false;

  const finish = async (outcome: Outcome, note?: string) => {
    await sink.finished(outcome, note);
    return outcome;
  };

  while (true) {
    if (options.signal?.aborted) return finish("stopped", "Stopped from Discord.");
    if (now() - started > options.followMs) {
      return finish("timeout", "Still working. I'll keep going in FluffyBot; open it there to follow along.");
    }
    // Busy first, then the transcript: words read after the turn was seen idle are final, never a streaming prefix.
    const busy = await threadBusy(api, request.botId, request.threadId);
    const { messages } = await api.messages(request.threadId, 80);
    const window = requestWindow(messages, request.sendId, seen);
    if (window) seen = true;
    if (!window) {
      await reportProgress({ phase: "queued", steps: 0, elapsedMs: now() - started });
      await sleep(options.pollMs);
      continue;
    }

    let openCards = 0;
    let steps = 0;
    let step: string | undefined;
    for (const [index, message] of window.entries()) {
      const card = cardOf(request.threadId, message);
      if (card) {
        openCards += 1;
        if (!shownCards.has(card.requestId)) {
          shownCards.add(card.requestId);
          await sink.card(card);
        }
        continue;
      }
      if (message.kind === "screen" && (message as { hasImage?: boolean }).hasImage) lastScreen = message;
      const words = stepOf(message);
      if (words) {
        steps += 1;
        step = words;
      }
      // A bot's words are final once something follows them or the turn is over; until then they may still stream.
      const settledText = message.role === "bot" && message.kind === "text" && message.text?.trim() &&
        (index < window.length - 1 || ended(message) || !busy);
      if (settledText && !sentTexts.has(message.id)) {
        sentTexts.add(message.id);
        const last = ended(message) || (!busy && index === window.length - 1);
        await sink.reply(message.text!.trim(), [...(last ? await pictures(message) : [])]);
        if (last) lastScreen = undefined;
      }
    }

    const terminal = window.findLast(ended);
    if (!busy && openCards === 0 && terminal) {
      return finish(terminal.turnSucceeded === false ? "failed" : "done");
    }
    // A turn that ended without a terminal line (stopped, crashed) shows as idle with nothing open, a few polls running.
    quietPolls = !busy && openCards === 0 ? quietPolls + 1 : 0;
    if (quietPolls >= 3) return finish(sentTexts.size ? "done" : "stopped", sentTexts.size ? undefined : "The bot stopped without replying.");

    await reportProgress({ phase: openCards ? "waiting" : "working", step, steps, elapsedMs: now() - started });
    // A long job is followed less eagerly: every pollMs for the first minute, then at most every 5 s.
    await sleep(now() - started > 60_000 ? Math.max(options.pollMs, Math.min(options.pollMs * 3, 5_000)) : options.pollMs);
  }

  async function reportProgress(progress: Progress) {
    const key = `${progress.phase}|${progress.step ?? ""}|${progress.steps}|${Math.floor(progress.elapsedMs / 10_000)}`;
    if (key === lastProgress) return;
    lastProgress = key;
    await sink.progress(progress);
  }

  async function pictures(reply: WireMessage): Promise<Picture[]> {
    const out: Picture[] = [];
    if (lastScreen) {
      const shot = await api.image(request.threadId, lastScreen.id).catch(() => null);
      if (shot) out.push({ name: "screen.png", bytes: shot.bytes, mime: shot.mime });
    }
    for (const attachment of reply.attachments ?? []) {
      if (attachment.kind !== "image" || out.length >= 4) continue;
      const file = await api.attachment(attachment.path).catch(() => null);
      if (file) out.push({ name: attachment.name ?? `image-${out.length + 1}.png`, bytes: file.bytes, mime: file.mime });
    }
    return out;
  }
}
