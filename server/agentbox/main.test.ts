import { describe, expect, it } from "vitest";

import { configFromEnv, DEFAULT_WARM_COMMAND } from "./main.ts";

const base = {
  GMI_AGENTBOX_API_KEY: "key",
  DOTBOX_AGENTBOX_AGENT: "dotbox-desktop",
  DOTBOX_ADAPTER_TOKEN: "0123456789abcdef0123",
};

describe("Agentbox adapter env config", () => {
  it("keeps snapshots on by default for v2 and off for v1", () => {
    expect(configFromEnv(base).adapter.snapshots).toBe(true);
    expect(configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1" }).adapter.snapshots).toBe(false);
    expect(configFromEnv({ ...base, DOTBOX_AGENTBOX_SNAPSHOTS: "off" }).adapter.snapshots).toBe(false);
  });

  it("runs commands over the shell channel and warms Chrome by default on v2 only", () => {
    expect(configFromEnv(base).adapter).toMatchObject({ shellChannel: true, warmCommand: DEFAULT_WARM_COMMAND });
    expect(configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1" }).adapter.shellChannel).toBe(false);
    expect(configFromEnv({ ...base, DOTBOX_AGENTBOX_SHELL_CHANNEL: "off" }).adapter.shellChannel).toBe(false);
    expect(() => configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1", DOTBOX_AGENTBOX_SHELL_CHANNEL: "on" })).toThrow(/needs GMI_AGENTBOX_API_VERSION=v2/);
    expect(configFromEnv({ ...base, DOTBOX_AGENTBOX_WARM_CMD: "" }).adapter.warmCommand).toBeUndefined();
    expect(configFromEnv({ ...base, DOTBOX_AGENTBOX_WARM_CMD: " true " }).adapter.warmCommand).toBe("true");
  });

  it("refuses snapshots on v1 and a lead time out of range", () => {
    expect(() => configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1", DOTBOX_AGENTBOX_SNAPSHOTS: "true" })).toThrow(/needs GMI_AGENTBOX_API_VERSION=v2/);
    expect(() => configFromEnv({ ...base, DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS: "60" })).toThrow(/DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS/);
    expect(configFromEnv({ ...base, DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS: "3600" }).adapter.snapshotLeadSeconds).toBe(3600);
  });
});
