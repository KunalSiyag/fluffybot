import { botShowsUnread } from "./bot-unread";
import { lastNonReceipt } from "./receipts";
import type { BotColor } from "../../shared/wire";
import { fluffyColor, type FluffyMood } from "../../shared/fluffy";
import type { LocaleKey } from "@/locales";

export { BOT_COLOR_NAMES, type BotColor } from "../../shared/wire";

export const MASCOT_STATES = [
  "sleeping", "waking", "idle", "listening", "thinking", "searching", "working",
  "excited", "surprised", "suspicious", "angry", "drowsy", "happy", "curious", "confused", "bored", "proud", "shy", "sad",
  "laughing", "scared", "playful", "celebrate",
  "orbit", "radar", "progress",
  "spawning", "humming", "loading", "dictating", "sending", "receiving", "uploading", "writing", "notifying", "alerting",
  "bouncing", "dragging", "powering-down",
] as const;

export type MascotState = (typeof MASCOT_STATES)[number];

export interface MascotHandle {
  blink: () => void;
  spin: (durationMs?: number) => void;
  setExpression: (index: number) => void;
}

const MOOD: Record<MascotState, FluffyMood> = {
  sleeping: "sleeping", "powering-down": "sleeping", drowsy: "sleeping",
  waking: "idle", idle: "idle", humming: "idle", bored: "idle", dragging: "idle",
  listening: "listening", curious: "listening", dictating: "listening", receiving: "listening",
  thinking: "thinking", searching: "thinking", suspicious: "thinking", confused: "thinking", orbit: "thinking", radar: "thinking",
  working: "working", writing: "working", loading: "working", progress: "working", sending: "working", uploading: "working",
  spawning: "working",
  excited: "happy", happy: "happy", proud: "happy", laughing: "happy", playful: "happy", celebrate: "happy", bouncing: "happy",
  surprised: "alert", scared: "alert", notifying: "alert", alerting: "alert",
  angry: "sad", shy: "sad", sad: "sad",
};

export function moodForState(state: MascotState): FluffyMood {
  return MOOD[state];
}

export const STATE_GROUPS = {
  Lifecycle: ["sleeping", "waking", "idle", "listening", "thinking", "searching", "working"],
  Reactions: [
    "excited",
    "surprised",
    "suspicious",
    "angry",
    "drowsy",
    "happy",
    "curious",
    "confused",
    "bored",
    "proud",
    "shy",
    "sad",
    "laughing",
    "scared",
    "playful",
    "celebrate",
  ],
  "Agent morphs": ["orbit", "radar", "progress"],
  "Product cycle": [
    "spawning",
    "humming",
    "loading",
    "dictating",
    "writing",
    "sending",
    "receiving",
    "uploading",
    "notifying",
    "alerting",
    "dragging",
    "bouncing",
    "powering-down",
  ],
} satisfies Record<string, MascotState[]>;

export const BOT_COLORS = {
  green: "#009957",
  blue: "#377FE6",
  red: "#D94B52",
  orange: "#E78531",
  purple: "#8057C8",
  cyan: "#0EA5C6",
  pink: "#D84F8B",
  yellow: "#D8A729",
  teal: "#01A492",
  coral: "#E5634E",
  silver: "#A8ADB4",
  chrome: "#5B6CFF",
} satisfies Record<BotColor, string>;

export const BOT_COLOR_LABEL = {
  green: "mascotColor.green", blue: "mascotColor.blue", red: "mascotColor.red", orange: "mascotColor.orange",
  purple: "mascotColor.purple", cyan: "mascotColor.cyan", pink: "mascotColor.pink", yellow: "mascotColor.yellow",
  teal: "mascotColor.teal", coral: "mascotColor.coral", silver: "mascotColor.silver",
  chrome: "mascotColor.chrome",
} as const satisfies Record<BotColor, LocaleKey>;

/** The colour a picker shows for `color`: the one its puppy's tile, ears and collar are drawn in. */
export function colorSwatch(color: BotColor): string {
  return fluffyColor(color);
}

export const MASCOT_MOTIONS = [
  "arrive",
  "switch",
  "customize",
  "alert",
  "thinking",
  "working",
  "launch",
  "success",
  "celebrate",
  "blink",
  "surprise",
  "failure",
] as const;

export type MascotMotion = "none" | (typeof MASCOT_MOTIONS)[number];

interface LegacyStates {
  [state: string]: MascotState;
}

const LEGACY_STATES: LegacyStates = {
  deadpan: "idle",
  friendly: "happy",
  focused: "working",
  thinking: "thinking",
  excited: "excited",
  sleepy: "drowsy",
  surprised: "surprised",
  skeptical: "suspicious",
  worried: "scared",
  mischievous: "playful",
};

const KNOWN_STATES = new Set<string>(MASCOT_STATES);

export function normalizeState(value: string | null | undefined): MascotState | null {
  if (!value) return null;
  if (KNOWN_STATES.has(value)) return value as MascotState;
  return LEGACY_STATES[value] ?? null;
}

/** One state for each face a person can tell apart. */
export const PICKABLE_STATES: MascotState[] = ["idle", "happy", "curious", "thinking", "working", "sleeping"];

type MascotMessage = {
  kind: string;
  tool?: { ok?: boolean };
};

export type MascotBotProfile = {
  name: string;
  title?: string;
  description?: string;
  mascotExpression?: string | null;
  busy?: boolean;
  unread?: boolean;
  tasks?: Array<{ unread?: boolean; routineRunId?: string }> | null;
  messages?: MascotMessage[];
};

export function stateForBot(bot: MascotBotProfile): MascotState {
  const pinned = normalizeState(bot.mascotExpression);
  if (pinned) return pinned;

  const last = lastNonReceipt(bot.messages);

  if (last?.kind === "activity" && last.tool?.ok === false) return "alerting";
  if (bot.busy) return "working";
  if (botShowsUnread(bot)) return "notifying";
  if (last?.kind === "options") return "curious";

  const profile = `${bot.name} ${bot.title ?? ""} ${bot.description ?? ""}`.toLowerCase();
  const matches = (words: RegExp) => words.test(profile);

  if (matches(/\b(code|coding|developer|development|engineer|engineering|build|debug|program|software)\b/)) {
    return "proud";
  }
  if (matches(/\b(research|researcher|search|investigate|strategy|strategist|study|learn|knowledge)\b/)) {
    return "curious";
  }
  if (matches(/\b(marketing|growth|launch|campaign|social|sales|outreach|brand)\b/)) {
    return "excited";
  }
  if (matches(/\b(overnight|night|background|async|queue|batch|long-running)\b/)) {
    return "drowsy";
  }
  if (matches(/\b(monitor|monitoring|incident|alert|watch|status|uptime|review|reviewer|audit|critic|critique|quality|qa|test|legal)\b/)) {
    return "curious";
  }
  if (matches(/\b(design|designer|creative|brainstorm|art|illustration|music|story)\b/)) {
    return "playful";
  }
  if (matches(/\b(support|help|success|onboarding|coach|teacher|guide|welcome)\b/)) {
    return "happy";
  }

  return "idle";
}
