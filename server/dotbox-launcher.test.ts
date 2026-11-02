import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { launchPlan, readOrCreateSecret } from "./dotbox-launcher.ts";

const base = { OPENAI_COMPAT_URL: "https://api.gmi-serving.com/v1", OPENAI_COMPAT_API_KEY: "gmi-inference" };

describe("launchPlan", () => {
  it("runs the server alone when nothing else is configured", () => {
    const plan = launchPlan(base, "/data/dotbox", "adapter-secret");
    expect(plan.adapter).toBeNull();
    expect(plan.bridge).toBeNull();
    expect(plan.serverEnv.OMB_BOAT_API).toBeUndefined();
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("gmi-inference");
  });

  it("points the server's cloud computers at the adapter with a shared secret", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", DOTBOX_AGENTBOX_AGENT: "dotbox-sandbox" }, "/data/dotbox", "adapter-secret");
    expect(plan.serverEnv.OMB_BOAT_API).toBe("http://127.0.0.1:8790");
    expect(plan.serverEnv.BOX_TOKEN).toBe("adapter-secret");
    expect(plan.adapter?.env.DOTBOX_ADAPTER_TOKEN).toBe("adapter-secret");
    expect(plan.adapter?.env.DOTBOX_ADAPTER_HOST).toBe("127.0.0.1");
  });

  it("keeps each secret in the one process that uses it", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", DOTBOX_AGENTBOX_AGENT: "a", DISCORD_BOT_TOKEN: "discord" }, "/d", "s");
    expect(plan.serverEnv.GMI_AGENTBOX_API_KEY).toBeUndefined();
    expect(plan.serverEnv.DISCORD_BOT_TOKEN).toBeUndefined();
    expect(plan.adapter?.env.GMI_AGENTBOX_API_KEY).toBe("compute");
    expect(plan.adapter?.env.DISCORD_BOT_TOKEN).toBeUndefined();
    expect(plan.adapter?.env.OPENAI_COMPAT_API_KEY).toBeUndefined();
    expect(plan.bridge?.env.DISCORD_BOT_TOKEN).toBe("discord");
    expect(plan.bridge?.env.GMI_AGENTBOX_API_KEY).toBeUndefined();
    expect(plan.bridge?.env.OPENAI_COMPAT_API_KEY).toBeUndefined();
    expect(plan.bridge?.env.BOX_TOKEN).toBeUndefined();
  });

  it("passes children an allowlist, so other secrets and a stray admin token never reach them", () => {
    const plan = launchPlan({ ...base, PATH: "/usr/bin", ANTHROPIC_API_KEY: "a", OPENMAUSBOT_TOKEN: "admin", GMI_AGENTBOX_API_KEY: "c", DOTBOX_AGENTBOX_AGENT: "x", DISCORD_BOT_TOKEN: "d", DISCORD_OWNER_IDS: "1" }, "/d", "s");
    for (const env of [plan.bridge!.env, plan.adapter!.env]) {
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.OPENMAUSBOT_TOKEN).toBeUndefined();
      expect(env.PATH).toBe("/usr/bin");
    }
    expect(plan.bridge!.env.DISCORD_OWNER_IDS).toBe("1");
    expect(plan.serverEnv.ANTHROPIC_API_KEY).toBe("a");
  });

  it("refuses half an Agentbox setup with a note instead of failing", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute" }, "/d", "s");
    expect(plan.adapter).toBeNull();
    expect(plan.notes.join(" ")).toMatch(/DOTBOX_AGENTBOX_AGENT/);
  });

  it("gives the bridge the local server, a token file and a state file on the data volume", () => {
    const plan = launchPlan({ ...base, DISCORD_BOT_TOKEN: "discord", OMB_PORT: "9000" }, "/data/dotbox", "s");
    expect(plan.bridge?.env.OPENMAUSBOT_URL).toBe("http://127.0.0.1:9000");
    expect(plan.bridge?.tokenFile).toBe("/data/dotbox/discord-client-token");
    expect(plan.bridge?.env.DOTBOX_DISCORD_STATE).toBe("/data/dotbox/discord-state.json");
  });
});

describe("readOrCreateSecret", () => {
  it("creates a private secret once and reuses it", () => {
    const path = join(mkdtempSync(join(tmpdir(), "dotbox-")), "nested", "secret");
    const first = readOrCreateSecret(path);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readOrCreateSecret(path)).toBe(first);
    expect(readFileSync(path, "utf8").trim()).toBe(first);
  });
});
