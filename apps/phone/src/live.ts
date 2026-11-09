import type { Message, RuntimeEvent, StepActivity } from "./types";

export type LivePhase = "thinking" | "reply" | StepActivity;

export interface LiveStatus {
  activity: LivePhase;
  target?: string;
  file?: string;
  bytes?: number;
  tail?: string[];
}

export interface LiveText {
  itemId: string;
  text: string;
  completed: boolean;
}

export interface Thought {
  text: string;
  startedAt: number;
  endedAt: number | null;
}

export interface LiveThread {
  turnId: string | null;
  ended: boolean;
  status: LiveStatus | null;
  texts: LiveText[];
  thoughts: Record<string, Thought>;
}

export const EMPTY_LIVE: LiveThread = { turnId: null, ended: true, status: null, texts: [], thoughts: {} };

function closeThought(live: LiveThread, at: number): Record<string, Thought> {
  const turnId = live.turnId;
  const open = turnId ? live.thoughts[turnId] : undefined;
  if (!turnId || !open || open.endedAt !== null) return live.thoughts;
  return { ...live.thoughts, [turnId]: { ...open, endedAt: at } };
}

export function applyRuntime(live: LiveThread, event: RuntimeEvent): LiveThread {
  const at = Date.parse(event.createdAt) || Date.now();
  const turnId = event.turnId ?? live.turnId;
  switch (event.type) {
    case "turn.started":
      return { ...live, turnId: event.turnId ?? null, ended: false, status: null, texts: [] };
    case "turn.completed":
    case "cap.exhausted":
    case "session.exited":
      return { ...live, ended: true, status: null, texts: [], thoughts: closeThought(live, at) };
    case "content.delta": {
      if (event.streamKind === "reasoning_text") {
        const key = turnId ?? "turn";
        const previous = live.thoughts[key];
        return {
          ...live,
          turnId,
          ended: false,
          status: { activity: "thinking" },
          thoughts: {
            ...live.thoughts,
            [key]: { text: (previous?.text ?? "") + event.delta, startedAt: previous?.startedAt ?? at, endedAt: null },
          },
        };
      }
      const itemId = event.itemId ?? "reply";
      const index = live.texts.findIndex((entry) => entry.itemId === itemId);
      const texts = [...live.texts];
      if (index < 0) texts.push({ itemId, text: event.delta, completed: false });
      else texts[index] = { ...texts[index]!, text: texts[index]!.text + event.delta };
      return { ...live, turnId, ended: false, status: { activity: "reply" }, texts, thoughts: closeThought(live, at) };
    }
    case "item.completed": {
      if (event.itemType !== "assistant_text") return { ...live, status: null };
      const itemId = event.itemId ?? "reply";
      const index = live.texts.findIndex((entry) => entry.itemId === itemId);
      const texts = [...live.texts];
      if (index < 0) texts.push({ itemId, text: event.text, completed: true });
      else texts[index] = { itemId, text: event.text, completed: true };
      return { ...live, status: null, texts };
    }
    case "item.started":
      if (event.itemType === "reasoning") return { ...live, turnId, ended: false, status: { activity: "thinking" } };
      return {
        ...live,
        turnId,
        ended: false,
        thoughts: closeThought(live, at),
        status: event.step ? { activity: event.step.activity, target: event.step.target } : { activity: "tool", target: event.title },
      };
    case "turn.progress":
      return {
        ...live,
        turnId,
        ended: false,
        thoughts: closeThought(live, at),
        status: { activity: event.activity, target: event.target ?? event.tool, file: event.file, bytes: event.bytes, tail: event.tail },
      };
    case "request.opened":
      return { ...live, status: null };
    default:
      return live;
  }
}

export function settleStoredText(live: LiveThread, message: Message): LiveThread {
  if (message.role !== "bot" || message.kind !== "text" || live.texts.length === 0) return live;
  const stored = message.text?.trim() ?? "";
  const texts = live.texts.filter((entry) => entry.text.trim() !== stored);
  if (texts.length === live.texts.length && message.turnId && message.turnId === live.turnId) {
    const firstCompleted = texts.findIndex((entry) => entry.completed);
    if (firstCompleted >= 0) texts.splice(firstCompleted, 1);
  }
  return texts.length === live.texts.length ? live : { ...live, texts };
}

export function phrase(status: LiveStatus | null): string {
  if (!status) return "Working";
  const target = status.file ?? status.target;
  switch (status.activity) {
    case "thinking": return "Thinking";
    case "reply": return "Writing a reply";
    case "write": return target ? `Writing ${baseName(target)}` : "Writing a file";
    case "edit": return target ? `Editing ${baseName(target)}` : "Editing a file";
    case "read": return target ? `Reading ${baseName(target)}` : "Reading";
    case "command": return target ? `Running ${target}` : "Running a command";
    case "web": return target ? `Browsing ${target}` : "Browsing the web";
    case "fetch": return target ? `Opening ${target}` : "Opening a page";
    case "search": return target ? `Searching ${target}` : "Searching";
    default: return target ? `Using ${target}` : "Working";
  }
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
