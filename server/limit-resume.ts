import { randomUUID } from "node:crypto";

import { AFTER_RESET_MS } from "../shared/limit-reset.ts";
import { resetClock } from "./limit-failover.ts";
import type { Routine, RoutineManager } from "./routines.ts";

const MAX_TITLE = 60;

/** What the continuation is told: the previous turn stopped on the limit, so it picks up from there without redoing work. */
export function continueInstructions(title: string, engine: string): string {
  return `Continue the conversation “${title}” where it stopped. Your previous turn here was cut off because ${engine}'s usage limit ` +
    "was reached before you finished. Read the conversation, pick up exactly where you left off and finish the work; do not redo " +
    "what is already done. Then say in a sentence or two what you finished.";
}

export interface LimitResumeDeps {
  routines: Pick<RoutineManager, "listRoutines" | "create" | "remove">;
  /** The conversation's title, or null when the bot has no such conversation. */
  threadTitle(botId: string, threadId: string): string | null;
  engineName(engine: string): string;
  botName(botId: string): string;
  /** FLUFFYBOT_LIMIT_RESUME and the bot's own "continue after a usage limit". */
  allowed(botId: string): boolean;
  /** One line in the conversation. */
  say(threadId: string, text: string): void;
  timeZone?: () => string;
}

/** FLUFFYBOT_LIMIT_RESUME=0 turns automatic continuation off for every bot. */
export function limitResumeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FLUFFYBOT_LIMIT_RESUME?.trim() !== "0";
}

/** The one continuation waiting in a conversation for a limit to reset, made by the button or by this. */
export function waitingContinuation(routines: readonly Routine[], botId: string, threadId: string): Routine | undefined {
  return routines.find((routine) => routine.enabled && routine.botId === botId && routine.sourceThreadId === threadId &&
    routine.schedule.type === "limit_reset" && routine.schedule.repeat === "once");
}

const shortTitle = (title: string) => (title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…` : title);

/** The continuation of a person's conversation a usage limit stopped: one per conversation, run in that conversation once
 * the limit resets, and called off when a later turn there works. */
export function createLimitResume(deps: LimitResumeDeps) {
  return {
    /** Arranges the continuation and says so; the one already waiting when there is one, null when it is off. */
    schedule(input: { botId: string; threadId: string; engine: string; resetsAt?: number; messageId?: string }): Routine | null {
      if (!deps.allowed(input.botId)) return null;
      const waiting = waitingContinuation(deps.routines.listRoutines(), input.botId, input.threadId);
      if (waiting) return waiting;
      const title = deps.threadTitle(input.botId, input.threadId);
      if (title === null) return null;
      const short = shortTitle(title);
      const engine = deps.engineName(input.engine);
      const routine = deps.routines.create({
        name: `Continue “${short}”`.slice(0, 80),
        prompt: continueInstructions(short, engine),
        botId: input.botId,
        enabled: true,
        schedule: { type: "limit_reset", engine: input.engine, repeat: "once" },
      }, {
        requestId: `limit-resume-${randomUUID()}`, messageId: input.messageId ?? `limit-resume-${input.threadId}`, botId: input.botId,
        threadId: input.threadId, action: "create", fingerprintVersion: 1, fingerprint: "limit-resume",
      });
      const when = input.resetsAt ? ` at ${resetClock(input.resetsAt + AFTER_RESET_MS, deps.timeZone?.())}` : " once it resets";
      deps.say(input.threadId, `${engine} reached its usage limit, so ${deps.botName(input.botId)} continues here${when}. To stop that, delete “${routine.name}” in Automations.`);
      return routine;
    },
    /** A later turn here worked, so the work went on: the waiting continuation is no longer needed. */
    cancel(botId: string, threadId: string): void {
      const waiting = waitingContinuation(deps.routines.listRoutines(), botId, threadId);
      if (waiting) deps.routines.remove(waiting.id);
    },
  };
}
