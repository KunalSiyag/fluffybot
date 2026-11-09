import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ensureBot, launchPlan, logPairingCode, readOrCreateSecret } from "./dotbox-launcher.ts";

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

  it("always runs the edge on 8080 unless DOTBOX_EDGE_PORT says otherwise", () => {
    expect(launchPlan(base, "/d", "s").edge.port).toBe("8080");
    expect(launchPlan({ ...base, DOTBOX_EDGE_PORT: "9090" }, "/d", "s").edge.port).toBe("9090");
  });

  it("runs inference and cloud computers on the GMI key saved at the first sign-in when the environment has none", () => {
    const waiting = launchPlan({ DOTBOX_AGENTBOX_AGENT: "dotbox-desktop" }, "/data/dotbox", "s");
    expect(waiting.adapter).toBeNull();
    expect(waiting.needsGmiKey).toBe(true);
    expect(waiting.serverEnv.DOTBOX_GMI_KEY_FILE).toBe("/data/dotbox/gmi-key");
    expect(waiting.notes.join(" ")).toMatch(/waiting for a GMI key/);

    const signedIn = launchPlan({ DOTBOX_AGENTBOX_AGENT: "dotbox-desktop" }, "/data/dotbox", "s", "saved-gmi-key");
    expect(signedIn.needsGmiKey).toBe(false);
    expect(signedIn.adapter?.env.GMI_AGENTBOX_API_KEY).toBe("saved-gmi-key");
    expect(signedIn.serverEnv.OPENAI_COMPAT_API_KEY).toBe("saved-gmi-key");
    expect(signedIn.serverEnv.OPENAI_COMPAT_URL).toBe("https://api.gmi-serving.com/v1");
    expect(signedIn.serverEnv.GMI_AGENTBOX_API_KEY).toBeUndefined();
  });

  it("prefers keys the environment gives over the saved one", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", DOTBOX_AGENTBOX_AGENT: "a" }, "/d", "s", "saved");
    expect(plan.adapter?.env.GMI_AGENTBOX_API_KEY).toBe("compute");
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("gmi-inference");
    expect(plan.needsGmiKey).toBe(false);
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

describe("launchPlan inference key", () => {
  it("maps the GMI-injected key and base URL onto OPENAI_COMPAT_* when those are unset", () => {
    const plan = launchPlan({ GMI_MAAS_API_KEY: " maas-key ", GMI_MAAS_BASE_URL: "https://maas.example/v1" }, "/d", "s");
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("maas-key");
    expect(plan.serverEnv.OPENAI_COMPAT_URL).toBe("https://maas.example/v1");
    expect(plan.serverEnv.GMI_MAAS_API_KEY).toBeUndefined();
    expect(plan.notes.join(" ")).toMatch(/GMI_MAAS_API_KEY/);
  });

  it("keeps an explicit OPENAI_COMPAT_API_KEY and never leaks the injected key to a child", () => {
    const plan = launchPlan(
      { ...base, GMI_MAAS_API_KEY: "maas-key", GMI_AGENTBOX_API_KEY: "compute", DOTBOX_AGENTBOX_AGENT: "a", DISCORD_BOT_TOKEN: "d" }, "/d", "s");
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("gmi-inference");
    expect(plan.serverEnv.GMI_MAAS_API_KEY).toBeUndefined();
    expect(plan.adapter?.env.GMI_MAAS_API_KEY).toBeUndefined();
    expect(plan.bridge?.env.GMI_MAAS_API_KEY).toBeUndefined();
  });
});

describe("ensureBot", () => {
  function fakeServer(handler: (req: { method: string; body: unknown }, res: import("node:http").ServerResponse) => void) {
    const requests: Array<{ method: string; body: unknown }> = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const parsed = { method: req.method ?? "", body: raw ? JSON.parse(raw) : undefined };
        requests.push(parsed);
        handler(parsed, res);
      });
    });
    return new Promise<{ port: string; requests: typeof requests; close(): void }>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("no port");
        resolve({ port: String(address.port), requests, close: () => server.close() });
      });
    });
  }

  it("creates the Dotbox bot on a fresh home and marks the home provisioned", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dotbox-"));
    const marker = join(dir, "bot-provisioned");
    const srv = await fakeServer((req, res) => {
      if (req.method === "GET") { res.end(JSON.stringify({ bots: [] })); return; }
      res.statusCode = 200;
      res.end(JSON.stringify({ bot: { id: "b1" } }));
    });
    const lines: string[] = [];
    await ensureBot(srv.port, { DOTBOX_BOT_TITLE: "Dotbox", OPENAI_COMPAT_MODEL: "openai/gpt-6-astra" }, marker, (l) => lines.push(l));
    expect(srv.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
    expect(srv.requests[1].body).toEqual({ name: "Dotbox", model: "openaiCompat/openai/gpt-6-astra", approvalMode: "ask", computer: "cloud" });
    expect(readFileSync(marker, "utf8").trim()).toBe("created");
    expect(lines.join(" ")).toMatch(/created the "Dotbox" bot/);
    srv.close();
  });

  it("does nothing when the home already has a bot, and remembers that", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dotbox-"));
    const marker = join(dir, "bot-provisioned");
    const srv = await fakeServer((_req, res) => res.end(JSON.stringify({ bots: [{ id: "b1" }] })));
    await ensureBot(srv.port, {}, marker, () => {});
    expect(srv.requests.map((r) => r.method)).toEqual(["GET"]);
    expect(readFileSync(marker, "utf8").trim()).toBe("present");
    srv.close();
  });

  it("leaves no marker when creation fails, so the next start retries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dotbox-"));
    const marker = join(dir, "bot-provisioned");
    const srv = await fakeServer((req, res) => {
      if (req.method === "GET") { res.end(JSON.stringify({ bots: [] })); return; }
      res.statusCode = 500;
      res.end("boom");
    });
    const lines: string[] = [];
    await ensureBot(srv.port, {}, marker, (l) => lines.push(l));
    expect(existsSync(marker)).toBe(false);
    expect(lines.join(" ")).toMatch(/creation failed \(500\)/);
    srv.close();
  });

  it("never touches the server when the marker says the home was provisioned", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dotbox-"));
    const marker = join(dir, "bot-provisioned");
    writeFileSync(marker, "created\n");
    await ensureBot("1", {}, marker, () => {
      throw new Error("must not log");
    });
  });
});

describe("logPairingCode", () => {
  it("posts a labelled pairing request and logs the code with its expiry", async () => {
    const requests: Array<{ method: string; body: unknown }> = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        requests.push({ method: req.method ?? "", body: raw ? JSON.parse(raw) : undefined });
        res.end(JSON.stringify({ code: "ABCD-EFGH", expiresAt: Date.now() + 300_000 }));
      });
    });
    const port = await new Promise<string>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("no port");
        resolve(String(address.port));
      });
    });
    const lines: string[] = [];
    await logPairingCode(port, (l) => lines.push(l));
    expect(requests).toEqual([{ method: "POST", body: { label: "dotbox owner" } }]);
    expect(lines.join(" ")).toMatch(/pairing code for the web app: ABCD-EFGH/);
    server.close();
  });

  it("logs a failure line instead of throwing", async () => {
    const lines: string[] = [];
    await logPairingCode("1", (l) => lines.push(l));
    expect(lines.join(" ")).toMatch(/pairing code:/);
  });
});

