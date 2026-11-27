import { describe, expect, it } from "vitest";

import { configFromEnv, DEFAULT_WARM_COMMAND, registerTemplate } from "./main.ts";

const base = {
  GMI_AGENTBOX_API_KEY: "key",
  FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-desktop",
  FLUFFYBOT_ADAPTER_TOKEN: "0123456789abcdef0123",
};

describe("Agentbox adapter env config", () => {
  it("keeps snapshots on by default for v2 and off for v1", () => {
    expect(configFromEnv(base).adapter.snapshots).toBe(true);
    expect(configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1" }).adapter.snapshots).toBe(false);
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_SNAPSHOTS: "off" }).adapter.snapshots).toBe(false);
  });

  it("runs commands over the shell channel and warms Chrome by default on v2 only", () => {
    expect(configFromEnv(base).adapter).toMatchObject({ shellChannel: true, warmCommand: DEFAULT_WARM_COMMAND });
    expect(configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1" }).adapter.shellChannel).toBe(false);
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_SHELL_CHANNEL: "off" }).adapter.shellChannel).toBe(false);
    expect(() => configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1", FLUFFYBOT_AGENTBOX_SHELL_CHANNEL: "on" })).toThrow(/needs GMI_AGENTBOX_API_VERSION=v2/);
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_WARM_CMD: "" }).adapter.warmCommand).toBeUndefined();
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_WARM_CMD: " true " }).adapter.warmCommand).toBe("true");
  });

  it("refuses snapshots on v1 and a lead time out of range", () => {
    expect(() => configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1", FLUFFYBOT_AGENTBOX_SNAPSHOTS: "true" })).toThrow(/needs GMI_AGENTBOX_API_VERSION=v2/);
    expect(() => configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_SNAPSHOT_LEAD_SECONDS: "60" })).toThrow(/FLUFFYBOT_AGENTBOX_SNAPSHOT_LEAD_SECONDS/);
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_SNAPSHOT_LEAD_SECONDS: "3600" }).adapter.snapshotLeadSeconds).toBe(3600);
  });
});

describe("registering the bots' computer Template", () => {
  it("is asked for only when a sandbox image is named, and only on v2", () => {
    expect(configFromEnv(base).template).toBeUndefined();
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE: "docker.io/example/sandbox:1" }).template).toEqual({
      name: base.FLUFFYBOT_AGENTBOX_AGENT,
      image: "docker.io/example/sandbox:1",
      idc: "us-central-iowa16",
      product: "gmi.sandbox.medium",
    });
    expect(configFromEnv({ ...base, FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE: "docker.io/example/sandbox:1", FLUFFYBOT_AGENTBOX_IDC: "eu-1", FLUFFYBOT_AGENTBOX_PRODUCT: "gmi.sandbox.small" }).template)
      .toMatchObject({ idc: "eu-1", product: "gmi.sandbox.small" });
    expect(configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1", FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE: "docker.io/example/sandbox:1" }).template).toBeUndefined();
  });

  it("retries a GMI hiccup, says what happened, and gives up without throwing", async () => {
    const template = { name: "fluffybot-desktop", image: "docker.io/example/sandbox:1", idc: "us-central-iowa16", product: "gmi.sandbox.medium" };
    const lines: string[] = [];
    let calls = 0;
    await registerTemplate({ ensureTemplate: async () => { calls += 1; if (calls === 1) throw new Error("System.Internal"); return "registered"; } }, template, { log: (line) => lines.push(line), sleep: async () => {} });
    expect(calls).toBe(2);
    expect(lines[0]).toMatch(/attempt 1 of 5.*System\.Internal/);
    expect(lines[1]).toMatch(/registered template fluffybot-desktop/);

    const failed: string[] = [];
    await registerTemplate({ ensureTemplate: async () => { throw new Error("401"); } }, template, { log: (line) => failed.push(line), sleep: async () => {}, attempts: 2 });
    expect(failed).toHaveLength(2);
  });
});
