import { describe, expect, it } from "vitest";

import { configFromEnv } from "./main.ts";

const base = { INSTABOX_API_KEY: "ibk_test-key", FLUFFYBOT_ADAPTER_TOKEN: "0123456789abcdef0123" };

describe("instabox adapter env config", () => {
  it("defaults to agent-browser's desktop display, the public API and the full command limit", () => {
    const config = configFromEnv(base);
    expect(config).toMatchObject({ baseUrl: "https://api.instabox.sh", host: "127.0.0.1", port: 8790 });
    expect(config.adapter).toMatchObject({ token: base.FLUFFYBOT_ADAPTER_TOKEN, display: ":1" });
    expect(config.adapter.templateId).toBeUndefined();
    expect(config.adapter.commandMaxSeconds).toBeUndefined();
  });

  it("names every missing setting without echoing the key", () => {
    let text = "";
    try {
      configFromEnv({ FLUFFYBOT_ADAPTER_TOKEN: "short" });
    } catch (error) {
      text = (error as Error).message;
    }
    expect(text).toMatch(/INSTABOX_API_KEY is not set/);
    expect(text).toMatch(/at least 16 characters/);
    expect(text).not.toContain("short");
  });

  it("checks sizes, idle pause and the computer's source against what instabox accepts", () => {
    expect(() => configFromEnv({ ...base, FLUFFYBOT_INSTABOX_VCPUS: "2" })).toThrow(/go together/);
    expect(configFromEnv({ ...base, FLUFFYBOT_INSTABOX_VCPUS: "2", FLUFFYBOT_INSTABOX_MEM_MIB: "4096" }).adapter).toMatchObject({ vcpus: 2, memMiB: 4096 });
    expect(() => configFromEnv({ ...base, FLUFFYBOT_INSTABOX_AUTO_SUSPEND_SECONDS: "90" })).toThrow(/whole minutes/);
    expect(() => configFromEnv({ ...base, FLUFFYBOT_INSTABOX_AUTO_SUSPEND_SECONDS: "330" })).toThrow(/whole minutes/);
    expect(configFromEnv({ ...base, FLUFFYBOT_INSTABOX_AUTO_SUSPEND_SECONDS: "0" }).adapter.autoSuspendAfterSeconds).toBe(0);
    expect(() => configFromEnv({ ...base, FLUFFYBOT_INSTABOX_TEMPLATE: "agent-browser", FLUFFYBOT_INSTABOX_SNAPSHOT: "s1" })).toThrow(/not both/);
    expect(() => configFromEnv({ ...base, FLUFFYBOT_ADAPTER_COMMAND_MAX_SECONDS: "900" })).toThrow(/from 5 to 600/);
    expect(configFromEnv({ ...base, FLUFFYBOT_INSTABOX_DESKTOP_VIEW_ONLY: "yes" }).adapter.desktopViewOnly).toBe(true);
  });
});
