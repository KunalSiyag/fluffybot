import { describe, expect, it } from "vitest";

import { adoptLegacyEnv, currentEnvName, isProductEnvName, renameLegacyEnv } from "./brand.ts";

describe("settings named the way earlier versions named them", () => {
  it("are read under their current names, and a current name already set wins", () => {
    const env: Record<string, string | undefined> = {
      OMB_DATA_DIR: "/data/.openmausbot", OPENMAUSBOT_URL: "http://127.0.0.1:8799", DOTBOX_GMI_KEY_FILE: "/k",
      MAUSBOT_INSTANCE: "i1", OGB_TOOL_LIMIT: "40", OPENMAUS_DEEPSEEK_MODELS_TIMEOUT_MS: "9", OMB_PORT: "8123", FLUFFYBOT_PORT: "8799",
      DOTBOX_BOT_ID: "discord-bot", OMB_BOT_ID: "harness-bot", PATH: "/usr/bin",
    };
    expect(adoptLegacyEnv(env).sort()).toEqual([
      "FLUFFYBOT_BOT_ID", "FLUFFYBOT_DATA_DIR", "FLUFFYBOT_DEEPSEEK_MODELS_TIMEOUT_MS", "FLUFFYBOT_DISCORD_BOT_ID", "FLUFFYBOT_GMI_KEY_FILE",
      "FLUFFYBOT_INSTANCE", "FLUFFYBOT_TOOL_LIMIT", "FLUFFYBOT_URL",
    ]);
    expect(env).toMatchObject({
      FLUFFYBOT_DATA_DIR: "/data/.openmausbot", FLUFFYBOT_URL: "http://127.0.0.1:8799", FLUFFYBOT_GMI_KEY_FILE: "/k", FLUFFYBOT_INSTANCE: "i1",
      FLUFFYBOT_PORT: "8799", FLUFFYBOT_DISCORD_BOT_ID: "discord-bot", FLUFFYBOT_BOT_ID: "harness-bot", OMB_PORT: "8123",
    });
  });

  it("the newer of two old names wins", () => {
    const env: Record<string, string | undefined> = { OMB_PUBLIC_URL: "https://older.example.test", DOTBOX_PUBLIC_URL: "https://newer.example.test" };
    adoptLegacyEnv(env);
    expect(env.FLUFFYBOT_PUBLIC_URL).toBe("https://newer.example.test");
  });

  it("are renamed for a program's own environment, so a child inherits each setting once", () => {
    const env: Record<string, string | undefined> = { OMB_CLOUD_BOAT_TOKEN: "t", OPENMAUSBOT_TOKEN: "s", DOTBOX_BOT_ID: "d", HOME: "/home/x" };
    expect(renameLegacyEnv(env).sort()).toEqual(["FLUFFYBOT_CLOUD_BOAT_TOKEN", "FLUFFYBOT_DISCORD_BOT_ID", "FLUFFYBOT_TOKEN"]);
    expect(env).toEqual({ FLUFFYBOT_CLOUD_BOAT_TOKEN: "t", FLUFFYBOT_TOKEN: "s", FLUFFYBOT_DISCORD_BOT_ID: "d", HOME: "/home/x" });
  });

  it("are the product's own names, with the current name they stand for", () => {
    for (const name of ["FLUFFYBOT_PORT", "OMB_PORT", "OPENMAUSBOT_URL", "DOTBOX_GMI_KEY", "OGB_X", "MAUSBOT_INSTANCE", "OPENMAUS_X"]) expect(isProductEnvName(name), name).toBe(true);
    for (const name of ["PATH", "HERMES_OPENMAUS_SCREENSHOT_COMPAT", "OMBX", "CLOUDFLARE_API_TOKEN_MAUSBOT_SI"]) expect(isProductEnvName(name), name).toBe(false);
    expect(currentEnvName("OMB_CLOUD_SECRETS_FD")).toBe("FLUFFYBOT_CLOUD_SECRETS_FD");
    expect(currentEnvName("OPENMAUSBOT_QWEN_OMLX_API_KEY")).toBe("FLUFFYBOT_QWEN_OMLX_API_KEY");
    expect(currentEnvName("DOTBOX_BOT_ID")).toBe("FLUFFYBOT_DISCORD_BOT_ID");
    expect(currentEnvName("FLUFFYBOT_PORT")).toBe("FLUFFYBOT_PORT");
    expect(currentEnvName("PATH")).toBeUndefined();
  });
});
