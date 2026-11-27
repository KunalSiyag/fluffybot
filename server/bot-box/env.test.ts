import { describe, expect, it } from "vitest";

import { BOX_ENV_NAMES, BOX_ENV_NEVER, boxEnvironment, boxEnvironmentAllows, instanceEnvNames } from "./env.ts";

describe("the box's environment allow-list", () => {
  it("keeps what an engine needs and drops the server's own settings and the control plane", () => {
    const kept = boxEnvironment({
      PATH: "/usr/bin", HOME: "/data", LANG: "C.UTF-8", TZ: "Europe/Berlin", LC_ALL: "C", TERM: "xterm",
      ANTHROPIC_API_KEY: "sk-ant-1", ANTHROPIC_BASE_URL: "http://127.0.0.1:18080/b/t/anthropic", CLAUDE_CONFIG_DIR: "/data/.claude",
      OPENAI_API_KEY: "sk-1", CODEX_HOME: "/data/.codex", FLUFFYBOT_HOOK_URL: "http://127.0.0.1:8799/api/internal/hook", FLUFFYBOT_COMMS_TOKEN: "cap",
      HTTPS_PROXY: "http://127.0.0.1:3128", NO_PROXY: "127.0.0.1", NPM_CONFIG_LOGLEVEL: "error", ELECTRON_RUN_AS_NODE: "1",
      FLUFFYBOT_CLOUD_BOOTSTRAP_SECRET: "s", FLUFFYBOT_CLOUD_MACHINE_ID: "m", FLUFFYBOT_CLOUD_ADMIN_URL: "https://a", FLUFFYBOT_LICENSE_KEY: "k",
      FLUFFYBOT_DATA_DIR: "/data/.fluffybot", FLUFFYBOT_PORT: "8799", FLUFFYBOT_LOOPBACK_TRUST: "owner", AWS_SECRET_ACCESS_KEY: "aws", SSH_AUTH_SOCK: "/x",
      SOME_RANDOM_NAME: "x", EMPTY: undefined,
    });
    expect(Object.keys(kept).sort()).toEqual([
      "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ELECTRON_RUN_AS_NODE", "FLUFFYBOT_COMMS_TOKEN", "FLUFFYBOT_HOOK_URL",
      "HOME", "HTTPS_PROXY", "LANG", "LC_ALL", "NO_PROXY", "NPM_CONFIG_LOGLEVEL", "OPENAI_API_KEY", "PATH", "TERM", "TZ",
    ]);
  });

  it("holds the server's own settings to the same rules under the names earlier versions gave them", () => {
    const kept = boxEnvironment({
      OMB_HOOK_URL: "http://127.0.0.1:8799/api/internal/hook", OPENMAUSBOT_TOKEN: "cap",
      OMB_CLOUD_BOOTSTRAP_SECRET: "s", DOTBOX_CLOUD_ADMIN_URL: "https://a", OMB_LICENSE_KEY: "k", OPENMAUSBOT_INSTALLATION_CREDENTIAL: "c",
      OMB_DATA_DIR: "/data/.openmausbot", DOTBOX_PORT: "8799", OMB_LOOPBACK_TRUST: "owner", OMB_CLOUD_SECRETS_FD: "3",
    });
    expect(Object.keys(kept).sort()).toEqual(["OMB_HOOK_URL", "OPENMAUSBOT_TOKEN"]);
    expect(boxEnvironmentAllows("OMB_COMPOSIO_BROKER_TOKEN", new Set(["FLUFFYBOT_COMPOSIO_BROKER_TOKEN"]))).toBe(false);
    expect(boxEnvironmentAllows("OMB_SOMETHING", new Set(), new Set(["OMB_SOMETHING"]))).toBe(true);
    expect(boxEnvironmentAllows("OMB_LICENSE_KEY", new Set(), new Set(["OMB_LICENSE_KEY"]))).toBe(false);
  });

  it("a denied name loses even against an allowing prefix, and the never-list beats everything", () => {
    expect(boxEnvironmentAllows("FLUFFYBOT_COMPOSIO_BROKER_TOKEN")).toBe(true);
    expect(boxEnvironmentAllows("FLUFFYBOT_COMPOSIO_BROKER_TOKEN", new Set(["FLUFFYBOT_COMPOSIO_BROKER_TOKEN"]))).toBe(false);
    for (const name of BOX_ENV_NEVER) expect(boxEnvironmentAllows(name), name).toBe(false);
    expect(boxEnvironmentAllows("FLUFFYBOT_CLOUD_ANYTHING")).toBe(false);
    expect(boxEnvironmentAllows("FLUFFYBOT_CLOUDFLARED_PATH")).toBe(true);
    expect(BOX_ENV_NAMES.has("PATH")).toBe(true);
  });

  it("keeps what Antigravity's runtime is started with: its harness, its file storage switch and the browser hook", () => {
    for (const name of ["ANTIGRAVITY_HARNESS_PATH", "AGY_ACP_FORCE_FILE_STORAGE", "BROWSER", "GEMINI_HOME"]) expect(boxEnvironmentAllows(name), name).toBe(true);
  });

  it("keeps the keys one spawn vouches for, under any name, past the allow-list and the deny, never past the never-list or FLUFFYBOT_", () => {
    const deny = new Set(["OPENCODE_API_KEY", "FLUFFYBOT_COMPOSIO_BROKER_TOKEN"]);
    const allow = new Set(["NANO_GPT_API_KEY", "OPENCODE_API_KEY", "FLUFFYBOT_LICENSE_KEY", "FLUFFYBOT_CLOUD_AI_TOKEN", "FLUFFYBOT_COMPOSIO_BROKER_TOKEN"]);
    const env = { NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "o", FLUFFYBOT_LICENSE_KEY: "l", FLUFFYBOT_CLOUD_AI_TOKEN: "c", FLUFFYBOT_COMPOSIO_BROKER_TOKEN: "b", DEEPSEEK_API_KEY: "d" };
    expect(boxEnvironment(env, deny, allow)).toEqual({ NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "o" });
    expect(boxEnvironment(env, deny)).toEqual({});
  });

  it("vouches only for the names the engine instance's own environment set, with its own value", () => {
    expect(instanceEnvNames({ NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "o", GONE: "g" }, { NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "server's", PATH: "/usr/bin" }))
      .toEqual(["NANO_GPT_API_KEY"]);
  });

  it("returns a fresh object, never the caller's", () => {
    const source = { PATH: "/usr/bin" };
    const kept = boxEnvironment(source);
    kept.PATH = "/changed";
    expect(source.PATH).toBe("/usr/bin");
  });
});
