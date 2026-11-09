import { describe, expect, it } from "vitest";

import { configFromEnv } from "./main.ts";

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

  it("refuses snapshots on v1 and a lead time out of range", () => {
    expect(() => configFromEnv({ ...base, GMI_AGENTBOX_API_VERSION: "v1", DOTBOX_AGENTBOX_SNAPSHOTS: "true" })).toThrow(/needs GMI_AGENTBOX_API_VERSION=v2/);
    expect(() => configFromEnv({ ...base, DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS: "60" })).toThrow(/DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS/);
    expect(configFromEnv({ ...base, DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS: "3600" }).adapter.snapshotLeadSeconds).toBe(3600);
  });
});
