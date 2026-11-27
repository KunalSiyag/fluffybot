import type { LiveThread, Thought } from "../live";
import { splitAttachedTags, type AttachedRef } from "../markdown/parse";
import { messageTime } from "../time";
import type { Message, TurnRecovery } from "../types";

export interface Speaker { botId: string; name: string; color: string }

export type ChatItem =
  | { kind: "user"; id: string; message: Message; text: string; attached: AttachedRef[]; senderName?: string }
  | { kind: "bot"; id: string; message: Message; speaker?: Speaker }
  | { kind: "card"; id: string; message: Message; speaker?: Speaker }
  | { kind: "work"; id: string; steps: Message[]; running: boolean; durationMs: number | null; speaker?: Speaker }
  | { kind: "goal"; id: string; message: Message }
  | { kind: "notice"; id: string; tone: "error" | "muted"; text: string; recovery?: TurnRecovery }
  | { kind: "thought"; id: string; thought: Thought; thinking: boolean }
  | { kind: "streaming"; id: string; text: string; speaker?: Speaker }
  | { kind: "divider"; id: string; text: string };

const STATUS_PREFIXES = ["notice:", "recovery:", "stopped:", "retrying"];

function noticeText(message: Message): { tone: "error" | "muted"; text: string; recovery?: TurnRecovery } | null {
  const tool = message.tool;
  if (!tool) return null;
  if (tool.name.startsWith("error:")) {
    return { tone: "error", text: tool.summary || tool.label || tool.output || tool.name.slice("error:".length).trim() || "Something went wrong." };
  }
  const prefix = STATUS_PREFIXES.find((candidate) => tool.name.startsWith(candidate));
  if (!prefix) return null;
  const rest = tool.name.slice(prefix.length).replace(/^[\s—:-]+/, "").trim();
  if (prefix === "stopped:") return { tone: "muted", text: tool.label || tool.summary || "Stopped" };
  const text = tool.label || tool.summary || rest || "Notice";
  return tool.recovery ? { tone: "muted", text, recovery: tool.recovery } : { tone: "muted", text };
}

export function buildTranscript(messages: Message[], live: LiveThread, liveSpeaker?: Speaker): ChatItem[] {
  const items: ChatItem[] = [];
  const thoughtShown = new Set<string>();
  let group: { steps: Message[]; before: number | null } | null = null;
  let lastTime: number | null = null;
  let lastSpeaker: string | null = null;

  const label = (message: Message): Speaker | undefined => {
    const from = message.from;
    if (!from) return undefined;
    if (from.botId === lastSpeaker) return undefined;
    lastSpeaker = from.botId;
    return { botId: from.botId, name: from.name, color: from.color };
  };

  const closeGroup = (after: number | null) => {
    if (!group) return;
    const steps = group.steps;
    const last = steps[steps.length - 1]!;
    const running = last.tool?.ok === undefined && !live.ended && live.turnId !== null && last.turnId === live.turnId;
    const start = group.before ?? messageTime(steps[0]!.at);
    const end = after ?? messageTime(last.at);
    items.push({
      kind: "work",
      id: `work-${steps[0]!.id}`,
      steps,
      running,
      durationMs: start && end && end >= start ? end - start : null,
      speaker: label(steps[0]!),
    });
    group = null;
  };

  const maybeThought = (message: Message) => {
    const turnId = message.turnId;
    if (!turnId || thoughtShown.has(turnId) || message.role !== "bot") return;
    const thought = live.thoughts[turnId];
    if (!thought) return;
    thoughtShown.add(turnId);
    items.push({ kind: "thought", id: `thought-${turnId}`, thought, thinking: thought.endedAt === null && !live.ended && live.turnId === turnId });
  };

  for (const message of messages) {
    const at = messageTime(message.at) || null;
    if (message.kind === "digest" || message.kind === "screen") continue;
    if (message.kind === "activity" && message.tool) {
      const notice = noticeText(message);
      if (notice) {
        closeGroup(at);
        items.push({ kind: "notice", id: message.id, ...notice });
        lastTime = at;
        continue;
      }
      maybeThought(message);
      if (!group) group = { steps: [], before: lastTime };
      group.steps.push(message);
      continue;
    }
    closeGroup(at);
    maybeThought(message);
    if ((message.kind === "options" && message.card)
      || (message.kind === "connector" && message.connector)
      || (message.kind === "secret" && message.secret)
      || (message.kind === "signin" && message.signIn)) {
      items.push({ kind: "card", id: message.id, message, speaker: label(message) });
    } else if (message.kind === "goal.run" && message.goalRun) {
      items.push({ kind: "goal", id: message.id, message });
    } else if (message.kind === "compaction") {
      items.push({ kind: "divider", id: message.id, text: "Earlier messages were summarized" });
    } else if (message.role === "user") {
      lastSpeaker = null;
      const { text, attached } = splitAttachedTags(message.text ?? "");
      if (text || attached.length) items.push({ kind: "user", id: message.id, message, text, attached, senderName: message.sender?.name });
    } else if (message.text?.trim() || message.attachments?.length) {
      items.push({ kind: "bot", id: message.id, message, speaker: label(message) });
    }
    lastTime = at;
  }
  closeGroup(null);

  const currentTurn = live.turnId;
  if (currentTurn && !thoughtShown.has(currentTurn) && live.thoughts[currentTurn]) {
    const thought = live.thoughts[currentTurn]!;
    items.push({ kind: "thought", id: `thought-${currentTurn}`, thought, thinking: thought.endedAt === null && !live.ended });
  }
  for (const text of live.texts) {
    if (!text.text.trim()) continue;
    const speaker: Speaker | undefined = liveSpeaker && liveSpeaker.botId !== lastSpeaker ? liveSpeaker : undefined;
    if (speaker) lastSpeaker = speaker.botId;
    items.push({ kind: "streaming", id: `live-${text.itemId}`, text: text.text, speaker });
  }
  return items;
}

export function stepTitle(message: Message): string {
  const tool = message.tool;
  if (!tool) return "Step";
  if (tool.label) return tool.label;
  const step = tool.step;
  if (step) {
    const target = step.target;
    switch (step.activity) {
      case "command": return `Ran ${target}`;
      case "write": return `Wrote ${target}`;
      case "edit": return `Edited ${target}`;
      case "read": return `Read ${target}`;
      case "web": return `Browsed ${target}`;
      case "fetch": return `Opened ${target}`;
      case "search": return `Searched ${target}`;
      default: return target ? `${tool.name} · ${target}` : tool.name;
    }
  }
  return tool.spoken || tool.summary || tool.name;
}

export function stepIcon(message: Message): "terminal-outline" | "create-outline" | "document-text-outline" | "globe-outline" | "search-outline" | "construct-outline" {
  switch (message.tool?.step?.activity) {
    case "command": return "terminal-outline";
    case "write":
    case "edit": return "create-outline";
    case "read": return "document-text-outline";
    case "web":
    case "fetch": return "globe-outline";
    case "search": return "search-outline";
    default: return "construct-outline";
  }
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
