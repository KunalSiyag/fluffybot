import { describe, expect, it } from "vitest";

import { boxHelper, boxWanted, cloudRole, detectBox } from "./detect.ts";

const tools = (found: Record<string, string>) => (name: string) => found[name] ?? null;

describe("deciding whether turns are boxed", () => {
  it("is on by default on a Cloud home, off everywhere else, and FLUFFYBOT_BOT_BOX decides either way", () => {
    expect(boxWanted({})).toBe("default");
    expect(boxWanted({ FLUFFYBOT_BOT_BOX: "0" })).toBe("off");
    expect(boxWanted({ FLUFFYBOT_BOT_BOX: "off" })).toBe("off");
    expect(boxWanted({ FLUFFYBOT_BOT_BOX: "1" })).toBe("on");
    expect(boxWanted({ FLUFFYBOT_BOT_BOX: "bwrap" })).toBe("on");
    expect(cloudRole({ FLUFFYBOT_CLOUD_ROLE: "home" })).toBe(true);
    expect(cloudRole({ FLUFFYBOT_CLOUD_ROLE: "team" })).toBe(true);
    expect(cloudRole({})).toBe(false);
    const working = { platform: "linux" as const, probe: () => true, which: tools({ bwrap: "/usr/bin/bwrap", socat: "/usr/bin/socat" }) };
    expect(detectBox({ env: {}, ...working })).toEqual({ box: "off", reason: "not-cloud", tools: null });
    expect(detectBox({ env: { FLUFFYBOT_CLOUD_ROLE: "home" }, ...working })).toEqual({ box: "bwrap", reason: null, tools: { bwrap: "/usr/bin/bwrap", socat: "/usr/bin/socat" } });
    expect(detectBox({ env: { FLUFFYBOT_CLOUD_ROLE: "home", FLUFFYBOT_BOT_BOX: "0" }, ...working })).toEqual({ box: "off", reason: "switched-off", tools: null });
    expect(detectBox({ env: { FLUFFYBOT_BOT_BOX: "1" }, ...working }).box).toBe("bwrap");
  });

  it("runs engines as the bots' own user when the root entrypoint started the helper, whatever bubblewrap could do", () => {
    const helper = { FLUFFYBOT_BOX_HELPER: "/run/fluffybot-box/helper.sock", FLUFFYBOT_BOX_GID: "1002" };
    const refusing = { platform: "linux" as const, probe: () => false, which: tools({ bwrap: "/usr/bin/bwrap" }) };
    expect(detectBox({ env: helper, ...refusing })).toEqual({ box: "user", reason: null, tools: null, helper: { socket: "/run/fluffybot-box/helper.sock", gid: 1002 } });
    expect(detectBox({ env: { ...helper, FLUFFYBOT_CLOUD_ROLE: "home" }, platform: "linux", probe: () => true, which: tools({ bwrap: "/usr/bin/bwrap" }) }).box).toBe("user");
    expect(detectBox({ env: { ...helper, FLUFFYBOT_BOT_BOX: "off" }, ...refusing })).toEqual({ box: "off", reason: "switched-off", tools: null });
    expect(detectBox({ env: helper, platform: "darwin" }).reason).toBe("not-cloud");
    for (const bad of [{ FLUFFYBOT_BOX_GID: "" }, { FLUFFYBOT_BOX_GID: "0" }, { FLUFFYBOT_BOX_GID: "10a" }, { FLUFFYBOT_BOX_HELPER: "run/helper.sock" }]) {
      expect(detectBox({ env: { ...helper, ...bad }, ...refusing })).toEqual({ box: "off", reason: "helper-misconfigured", tools: null });
    }
    expect(boxHelper({})).toBeNull();
  });

  it("never runs unboxed turns by surprise: no bwrap, a refusing kernel or another platform report off with the reason", () => {
    const env = { FLUFFYBOT_CLOUD_ROLE: "home" };
    expect(detectBox({ env, platform: "darwin", probe: () => true, which: tools({ bwrap: "/x" }) })).toEqual({ box: "off", reason: "not-linux", tools: null });
    expect(detectBox({ env, platform: "linux", probe: () => true, which: tools({}) })).toEqual({ box: "off", reason: "no-bwrap", tools: null });
    expect(detectBox({ env, platform: "linux", probe: () => false, which: tools({ bwrap: "/usr/bin/bwrap" }) })).toEqual({ box: "off", reason: "userns-refused", tools: null });
    expect(detectBox({ env, platform: "linux", probe: () => true, which: tools({ bwrap: "/usr/bin/bwrap" }) }).tools).toEqual({ bwrap: "/usr/bin/bwrap", socat: null });
  });
});
