import { afterEach, describe, expect, it, vi } from "vitest";

import { continueInstructions, createLimitResume, limitResumeEnabled } from "./limit-resume.ts";
import type { Routine, RoutineInput, RoutineRequestCommit } from "./routines.ts";

function harness(allowed = true, timeZone = "UTC") {
  const routines: Routine[] = [];
  const said: Array<{ threadId: string; text: string }> = [];
  const resume = createLimitResume({
    routines: {
      listRoutines: () => routines,
      create: (input: RoutineInput, request?: Omit<RoutineRequestCommit, "action"> & { action: "create" }) => {
        const routine = { id: `r${routines.length + 1}`, ...input, sourceThreadId: request?.threadId, nextRunAt: null, createdAt: 0, updatedAt: 0 } as unknown as Routine;
        routines.push(routine);
        return routine;
      },
      remove: (id: string) => {
        const index = routines.findIndex((routine) => routine.id === id);
        if (index >= 0) routines.splice(index, 1);
        return index >= 0;
      },
    },
    threadTitle: (_botId, threadId) => (threadId === "gone" ? null : "Quarterly report"),
    engineName: () => "Claude",
    botName: () => "Kai",
    allowed: () => allowed,
    say: (threadId, text) => said.push({ threadId, text }),
    timeZone: () => timeZone,
  });
  return { resume, routines, said };
}

describe("continuing after a usage limit", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("arranges one continuation in the conversation, run once the limit resets, and says when", () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-29T15:00:00Z"), toFake: ["Date"] });
    const { resume, routines, said } = harness();
    const resetsAt = Date.parse("2026-11-29T17:00:00Z");
    const routine = resume.schedule({ botId: "kai", threadId: "t1", engine: "claude", resetsAt, messageId: "m1" });
    expect(routine).toMatchObject({
      name: "Continue “Quarterly report”", botId: "kai", sourceThreadId: "t1", enabled: true,
      prompt: continueInstructions("Quarterly report", "Claude"), schedule: { type: "limit_reset", engine: "claude", repeat: "once" },
    });
    expect(said).toEqual([{ threadId: "t1", text: "Claude reached its usage limit, so Kai continues here at 5:01 PM. To stop that, delete “Continue “Quarterly report”” in Automations." }]);
    expect(resume.schedule({ botId: "kai", threadId: "t1", engine: "claude", resetsAt }), "a second stop waits on the same one").toBe(routine);
    expect(routines).toHaveLength(1);
    expect(said).toHaveLength(1);
  });

  it("names the day when the limit resets on a later one in the person's time zone", () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-29T18:00:00Z"), toFake: ["Date"] });
    const { resume, said } = harness(true, "Asia/Kolkata");
    resume.schedule({ botId: "kai", threadId: "t1", engine: "claude", resetsAt: Date.parse("2026-11-29T19:00:00Z") });
    expect(said[0]!.text).toContain("continues here at Mon 12:31 AM.");
  });

  it("says it waits for the reset when its time is not known", () => {
    const { resume, said } = harness();
    resume.schedule({ botId: "kai", threadId: "t1", engine: "claude" });
    expect(said[0]!.text).toContain("continues here once it resets.");
  });

  it("arranges nothing when it is turned off, or the conversation is gone", () => {
    expect(harness(false).resume.schedule({ botId: "kai", threadId: "t1", engine: "claude" })).toBeNull();
    const { resume, routines } = harness();
    expect(resume.schedule({ botId: "kai", threadId: "gone", engine: "claude" })).toBeNull();
    expect(routines).toEqual([]);
  });

  it("calls the continuation off once a later turn in the conversation worked", () => {
    const { resume, routines } = harness();
    resume.schedule({ botId: "kai", threadId: "t1", engine: "claude" });
    resume.cancel("kai", "t2");
    expect(routines).toHaveLength(1);
    resume.cancel("kai", "t1");
    expect(routines).toEqual([]);
  });

  it("is on unless FLUFFYBOT_LIMIT_RESUME=0", () => {
    expect(limitResumeEnabled({})).toBe(true);
    expect(limitResumeEnabled({ FLUFFYBOT_LIMIT_RESUME: "0" })).toBe(false);
  });
});
