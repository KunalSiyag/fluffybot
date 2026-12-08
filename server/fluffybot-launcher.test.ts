import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { adoptLegacyEnv } from "../shared/brand.ts";
import { AgentboxV2Client } from "./agentbox/client-v2.ts";
import { createFakeAgentboxV2, FAKE_V2_BASE } from "./agentbox/fake-agentbox-v2.ts";
import { acquireDataDirLease } from "./data-dir-lease.ts";
import { createHomeBackup } from "./fluffybot-home-backup.ts";
import {
  clearEarlierContainers, ensureBot, holdHome, homeToAdopt, launchPlan, logPairingCode, readOrCreateSecret, reportUnlinkedComputers, stopAll, supervise,
} from "./fluffybot-launcher.ts";
import { gmiKeyHash } from "./gmi-auth.ts";

const base = { OPENAI_COMPAT_URL: "https://api.gmi-serving.com/v1", OPENAI_COMPAT_API_KEY: "gmi-inference" };

describe("launchPlan", () => {
  it("runs the server alone when nothing else is configured", () => {
    const plan = launchPlan(base, "/data/fluffybot", "adapter-secret");
    expect(plan.adapter).toBeNull();
    expect(plan.bridge).toBeNull();
    expect(plan.serverEnv.FLUFFYBOT_BOAT_API).toBeUndefined();
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("gmi-inference");
  });

  it("points the server's cloud computers at the adapter with a shared secret", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-sandbox" }, "/data/fluffybot", "adapter-secret");
    expect(plan.serverEnv.FLUFFYBOT_BOAT_API).toBe("http://127.0.0.1:8790");
    expect(plan.serverEnv.BOX_TOKEN).toBe("adapter-secret");
    expect(plan.adapter?.env.FLUFFYBOT_ADAPTER_TOKEN).toBe("adapter-secret");
    expect(plan.adapter?.env.FLUFFYBOT_ADAPTER_HOST).toBe("127.0.0.1");
  });

  it("keeps each secret in the one process that uses it", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", FLUFFYBOT_AGENTBOX_AGENT: "a", DISCORD_BOT_TOKEN: "discord" }, "/d", "s");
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

  it("runs the instabox adapter when an instabox key is set, and keeps that key out of every other process", () => {
    const plan = launchPlan({
      ...base, INSTABOX_API_KEY: "instabox-key", FLUFFYBOT_INSTABOX_SNAPSHOT: "s1", GMI_AGENTBOX_API_KEY: "compute", FLUFFYBOT_AGENTBOX_AGENT: "a",
      DISCORD_BOT_TOKEN: "discord",
    }, "/d", "adapter-secret");
    expect(plan.adapter).toMatchObject({ name: "instabox adapter", script: "instabox/main.js" });
    expect(plan.adapter?.env).toMatchObject({
      INSTABOX_API_KEY: "instabox-key", FLUFFYBOT_INSTABOX_SNAPSHOT: "s1", FLUFFYBOT_ADAPTER_TOKEN: "adapter-secret", FLUFFYBOT_ADAPTER_HOST: "127.0.0.1",
    });
    expect(plan.adapter?.env.GMI_AGENTBOX_API_KEY).toBeUndefined();
    expect(plan.adapter?.env.DISCORD_BOT_TOKEN).toBeUndefined();
    expect(plan.serverEnv).toMatchObject({ FLUFFYBOT_BOAT_API: "http://127.0.0.1:8790", BOX_TOKEN: "adapter-secret" });
    expect(plan.serverEnv.INSTABOX_API_KEY).toBeUndefined();
    expect(plan.bridge?.env.INSTABOX_API_KEY).toBeUndefined();
    expect(plan.notes).toContain("Cloud computers: instabox through the local adapter (INSTABOX_API_KEY is set, so GMI Agentbox is not used).");

    const agentbox = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", FLUFFYBOT_AGENTBOX_AGENT: "a", INSTABOX_API_URL: "http://x" }, "/d", "s");
    expect(agentbox.adapter).toMatchObject({ name: "agentbox adapter", script: "agentbox/main.js" });
    expect(agentbox.adapter?.env.INSTABOX_API_URL).toBeUndefined();
  });

  it("passes children an allowlist, so other secrets and a stray admin token never reach them", () => {
    const plan = launchPlan({ ...base, PATH: "/usr/bin", ANTHROPIC_API_KEY: "a", FLUFFYBOT_TOKEN: "admin", GMI_AGENTBOX_API_KEY: "c", FLUFFYBOT_AGENTBOX_AGENT: "x", DISCORD_BOT_TOKEN: "d", DISCORD_OWNER_IDS: "1" }, "/d", "s");
    for (const env of [plan.bridge!.env, plan.adapter!.env]) {
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.FLUFFYBOT_TOKEN).toBeUndefined();
      expect(env.PATH).toBe("/usr/bin");
    }
    expect(plan.bridge!.env.DISCORD_OWNER_IDS).toBe("1");
    expect(plan.serverEnv.ANTHROPIC_API_KEY).toBe("a");
  });

  it("refuses half an Agentbox setup with a note instead of failing", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute" }, "/d", "s");
    expect(plan.adapter).toBeNull();
    expect(plan.notes.join(" ")).toMatch(/FLUFFYBOT_AGENTBOX_AGENT/);
  });

  it("always runs the edge on 8080 unless FLUFFYBOT_EDGE_PORT says otherwise", () => {
    expect(launchPlan(base, "/d", "s").edge.port).toBe("8080");
    expect(launchPlan({ ...base, FLUFFYBOT_EDGE_PORT: "9090" }, "/d", "s").edge.port).toBe("9090");
  });

  it("serves the phone app for the Expo account it is given, and for none when the name is not one", () => {
    const named = launchPlan({ ...base, FLUFFYBOT_EXPO_USERNAME: " kunal_s " }, "/d", "s");
    expect(named.edge.expoUsername).toBe("kunal_s");
    expect(named.notes.join(" ")).not.toMatch(/Expo/);

    const none = launchPlan(base, "/d", "s");
    expect(none.edge.expoUsername).toBe("");
    expect(none.notes.join(" ")).toMatch(/Expo Go on an iPhone will not open it/);

    const forged = launchPlan({ ...base, FLUFFYBOT_EXPO_USERNAME: 'a","developer":"' }, "/d", "s");
    expect(forged.edge.expoUsername).toBe("");
    expect(forged.notes.join(" ")).toMatch(/not an Expo account name/);
  });

  it("runs inference and cloud computers on the GMI key saved at the first sign-in when the environment has none", () => {
    const waiting = launchPlan({ FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-desktop" }, "/data/fluffybot", "s");
    expect(waiting.adapter).toBeNull();
    expect(waiting.needsGmiKey).toBe(true);
    expect(waiting.serverEnv.FLUFFYBOT_GMI_KEY_FILE).toBe(join("/data/fluffybot", "gmi-key"));
    expect(waiting.notes.join(" ")).toMatch(/waiting for a GMI key/);

    const signedIn = launchPlan({ FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-desktop" }, "/data/fluffybot", "s", "saved-gmi-key");
    expect(signedIn.needsGmiKey).toBe(false);
    expect(signedIn.adapter?.env.GMI_AGENTBOX_API_KEY).toBe("saved-gmi-key");
    expect(signedIn.serverEnv.OPENAI_COMPAT_API_KEY).toBe("saved-gmi-key");
    expect(signedIn.serverEnv.OPENAI_COMPAT_URL).toBe("https://api.gmi-serving.com/v1");
    expect(signedIn.serverEnv.GMI_AGENTBOX_API_KEY).toBeUndefined();
  });

  it("prefers keys the environment gives over the saved one", () => {
    const plan = launchPlan({ ...base, GMI_AGENTBOX_API_KEY: "compute", FLUFFYBOT_AGENTBOX_AGENT: "a" }, "/d", "s", "saved");
    expect(plan.adapter?.env.GMI_AGENTBOX_API_KEY).toBe("compute");
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("gmi-inference");
    expect(plan.needsGmiKey).toBe(false);
  });

  it("runs inference on the key the FluffyBot was set up with when GMI injects none, and tells the server only its hash", () => {
    const plan = launchPlan({ GMI_AGENTBOX_API_KEY: "the-persons-key", FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-desktop" }, "/d", "s");
    expect(plan.needsGmiKey).toBe(false);
    expect(plan.serverEnv.OPENAI_COMPAT_API_KEY).toBe("the-persons-key");
    expect(plan.serverEnv.OPENAI_COMPAT_URL).toBe("https://api.gmi-serving.com/v1");
    expect(plan.serverEnv.FLUFFYBOT_GMI_KEY_SHA256).toBe(gmiKeyHash("the-persons-key"));
    expect(plan.adapter?.env.FLUFFYBOT_GMI_KEY_SHA256).toBeUndefined();
    expect(launchPlan({ FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-desktop" }, "/d", "s").serverEnv.FLUFFYBOT_GMI_KEY_SHA256).toBeUndefined();
  });

  it("gives the bridge the local server, a token file and a state file on the data volume", () => {
    const plan = launchPlan({ ...base, DISCORD_BOT_TOKEN: "discord", FLUFFYBOT_PORT: "9000" }, "/data/fluffybot", "s");
    expect(plan.bridge?.env.FLUFFYBOT_URL).toBe("http://127.0.0.1:9000");
    expect(plan.bridge?.tokenFile).toBe(join("/data/fluffybot", "discord-client-token"));
    expect(plan.bridge?.env.FLUFFYBOT_DISCORD_STATE).toBe(join("/data/fluffybot", "discord-state.json"));
  });
});

describe("readOrCreateSecret", () => {
  it("creates a private secret once and reuses it", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fluffybot-")), "nested", "secret");
    const first = readOrCreateSecret(path);
    expect(first.length).toBeGreaterThanOrEqual(32);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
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
      { ...base, GMI_MAAS_API_KEY: "maas-key", GMI_AGENTBOX_API_KEY: "compute", FLUFFYBOT_AGENTBOX_AGENT: "a", DISCORD_BOT_TOKEN: "d" }, "/d", "s");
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

  it("creates the FluffyBot bot on a fresh home and marks the home provisioned", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-"));
    const marker = join(dir, "bot-provisioned");
    const srv = await fakeServer((req, res) => {
      if (req.method === "GET") { res.end(JSON.stringify({ bots: [] })); return; }
      res.statusCode = 200;
      res.end(JSON.stringify({ bot: { id: "b1" } }));
    });
    const lines: string[] = [];
    await ensureBot(srv.port, { FLUFFYBOT_BOT_TITLE: "FluffyBot", OPENAI_COMPAT_MODEL: "openai/gpt-6-astra" }, marker, (l) => lines.push(l));
    expect(srv.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
    expect(srv.requests[1].body).toEqual({ name: "FluffyBot", model: "openaiCompat/openai/gpt-6-astra", approvalMode: "ask", computer: "cloud" });
    expect(readFileSync(marker, "utf8").trim()).toBe("created");
    expect(lines.join(" ")).toMatch(/created the "FluffyBot" bot/);
    srv.close();
  });

  it("does nothing when the home already has a bot, and remembers that", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-"));
    const marker = join(dir, "bot-provisioned");
    const srv = await fakeServer((_req, res) => res.end(JSON.stringify({ bots: [{ id: "b1" }] })));
    await ensureBot(srv.port, {}, marker, () => {});
    expect(srv.requests.map((r) => r.method)).toEqual(["GET"]);
    expect(readFileSync(marker, "utf8").trim()).toBe("present");
    srv.close();
  });

  it("leaves no marker when creation fails, so the next start retries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-"));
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
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-"));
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
    expect(requests).toEqual([{ method: "POST", body: { label: "fluffybot owner" } }]);
    expect(lines.join(" ")).toMatch(/pairing code for the web app: ABCD-EFGH/);
    server.close();
  });

  it("logs a failure line instead of throwing", async () => {
    const lines: string[] = [];
    await logPairingCode("1", (l) => lines.push(l));
    expect(lines.join(" ")).toMatch(/pairing code:/);
  });
});


describe("supervise", () => {
  const slowToStop = () => spawn(process.execPath, ["-e", "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300)); setInterval(() => {}, 1000); console.log('up')"], { stdio: ["ignore", "pipe", "ignore"] });

  // Windows has no SIGTERM: kill() ends the child at once, so it never runs a shutdown of its own.
  it.skipIf(process.platform === "win32")("resolves stop() only once the child has finished its own shutdown", async () => {
    let child: ReturnType<typeof slowToStop> | undefined;
    const supervised = supervise("slow", () => (child = slowToStop()), () => {});
    await new Promise((resolve) => child!.stdout!.once("data", resolve));
    const asked = Date.now();
    await supervised.stop();
    expect(Date.now() - asked).toBeGreaterThanOrEqual(250);
    expect(child!.exitCode).toBe(0);
  });

  it("does not restart a child it was asked to stop", async () => {
    let starts = 0;
    const supervised = supervise("slow", () => { starts += 1; return slowToStop(); }, () => {});
    await supervised.stop();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(starts).toBe(1);
  });
});

describe("homeToAdopt", () => {
  const KEY = "owner-key";
  const self = { instance: "me", settled: () => false };
  const handover = { settled: self.settled, status: () => ({ version: 1 as const, instance: self.instance, state: "serving" as const }) };
  const fresh = () => join(mkdtempSync(join(tmpdir(), "fluffybot-adopt-")), ".fluffybot", "fluffybot");

  /** A GMI account with this container, an older FluffyBot, and a bot's computer, each answering at its own address. */
  const account = (old: { state?: string; key?: string; version?: number } = {}): typeof fetch => async (input, init) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://api.gmi-serving.com/v1/agents/tasks")) {
      return json({ items: [
        { id: "t-new", task_status: "running", endpoint_url: "https://new.example/", deployment_slug: "fluffybot-app-5" },
        { id: "t-old", task_status: "running", endpoint_url: "https://old.example/", deployment_slug: "fluffybot-app-4-kunal" },
        { id: "t-pc", task_status: "running", endpoint_url: "https://pc.example/", deployment_slug: "fluffybot-desktop" },
      ] });
    }
    if (url === "https://new.example/fluffybot/handover") return json({ version: 1, instance: "me", state: "serving" });
    if (url === "https://old.example/fluffybot/handover") return json({ version: old.version ?? 1, instance: "them", state: old.state ?? "serving" });
    if (url === "https://old.example/fluffybot/handover/check") {
      const auth = new Headers(init?.headers).get("authorization");
      return json({}, auth === `Bearer ${old.key ?? KEY}` ? 200 : 401);
    }
    throw new Error(`unexpected request ${url}`);
  };

  it("takes the home of the person's older FluffyBot on a never-used home", async () => {
    const env = { FLUFFYBOT_HANDOVER: "previous", GMI_AGENTBOX_API_KEY: KEY };
    await expect(homeToAdopt(env, fresh(), handover, () => {}, account())).resolves.toBe("https://old.example");
  });

  it("takes the home of the box released as Dotbox, set up with the settings' earlier names", async () => {
    const env: NodeJS.ProcessEnv = { DOTBOX_HANDOVER: "previous", GMI_AGENTBOX_API_KEY: KEY };
    adoptLegacyEnv(env);
    const dotbox: typeof fetch = async (input, init) => {
      const url = String(input);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (url.startsWith("https://api.gmi-serving.com/v1/agents/tasks")) {
        return json({ items: [
          { id: "t-new", task_status: "running", endpoint_url: "https://new.example/", deployment_slug: "fluffybot-app-11", display_name: "fluffybot" },
          { id: "t-old", task_status: "running", endpoint_url: "https://old.example/", deployment_slug: "dotbox-app-10", display_name: "dotbox" },
          { id: "t-pc", task_status: "running", endpoint_url: "https://pc.example/", deployment_slug: "dotbox-desktop" },
        ] });
      }
      if (url === "https://new.example/fluffybot/handover") return json({ version: 1, instance: "me", state: "serving" });
      if (url === "https://old.example/dotbox/handover") return json({ version: 1, instance: "them", state: "serving" });
      if (url === "https://old.example/dotbox/handover/check") return json({}, new Headers(init?.headers).get("authorization") === `Bearer ${KEY}` ? 200 : 401);
      if (url.startsWith("https://old.example/")) return new Response("<!doctype html><title>Dotbox</title>", { status: 200 });
      throw new Error(`unexpected request ${url}`);
    };
    await expect(homeToAdopt(env, fresh(), handover, () => {}, dotbox)).resolves.toBe("https://old.example");
  });

  it("starts empty when the older FluffyBot cannot send its home or runs on another key", async () => {
    const env = { FLUFFYBOT_HANDOVER: "previous", GMI_AGENTBOX_API_KEY: KEY };
    await expect(homeToAdopt(env, fresh(), handover, () => {}, account({ version: 0 }))).resolves.toBeNull();
    await expect(homeToAdopt(env, fresh(), handover, () => {}, account({ key: "other" }))).resolves.toBeNull();
    await expect(homeToAdopt(env, fresh(), handover, () => {}, account({ state: "moved" }))).resolves.toBeNull();
  });

  it("never looks for another home once this one has run, or when it was not set up to", async () => {
    const used = fresh();
    mkdirSync(used, { recursive: true });
    const never: typeof fetch = async () => { throw new Error("no request expected"); };
    await expect(homeToAdopt({ FLUFFYBOT_HANDOVER: "previous", GMI_AGENTBOX_API_KEY: KEY }, used, handover, () => {}, never)).resolves.toBeNull();
    await expect(homeToAdopt({ GMI_AGENTBOX_API_KEY: KEY }, fresh(), handover, () => {}, never)).resolves.toBeNull();
  });

  it("waits for an older FluffyBot it cannot reach, so the app that started this one can send its home", async () => {
    const env = { FLUFFYBOT_HANDOVER: "previous", GMI_AGENTBOX_API_KEY: KEY };
    const cut: typeof fetch = async (input, init) => {
      if (String(input).startsWith("https://old.example/")) throw new TypeError("fetch failed");
      return account()(input, init);
    };
    const lines: string[] = [];
    await expect(homeToAdopt(env, fresh(), handover, (line) => lines.push(line), cut)).resolves.toBe("https://old.example");
    expect(lines).toEqual([
      "handover: fluffybot-app-4-kunal (https://old.example) cannot send its home here: it cannot be reached from here",
      "handover: waiting for fluffybot-app-4-kunal's home, from it or from the app that started this FluffyBot",
    ]);
  });

  it("asks GMI for the list again when it gives none, and says why it gave up after six tries", async () => {
    const env = { FLUFFYBOT_HANDOVER: "previous", GMI_AGENTBOX_API_KEY: KEY };
    let lists = 0;
    const flaky = (failures: number): typeof fetch => async (input, init) => {
      if (String(input).startsWith("https://api.gmi-serving.com/v1/agents/tasks") && ++lists <= failures) throw new TypeError("fetch failed");
      return account()(input, init);
    };
    const waits: number[] = [];
    const lines: string[] = [];
    await expect(homeToAdopt(env, fresh(), handover, (line) => lines.push(line), flaky(2), async (ms) => { waits.push(ms); })).resolves.toBe("https://old.example");
    expect(waits).toEqual([15_000, 15_000]);
    expect(lines).toEqual([
      "handover: GMI did not list this account's FluffyBots (attempt 1 of 6); asking again in 15s",
      "handover: GMI did not list this account's FluffyBots (attempt 2 of 6); asking again in 15s",
    ]);

    lists = 0;
    lines.length = 0;
    await expect(homeToAdopt(env, fresh(), handover, (line) => lines.push(line), flaky(99), async () => {})).resolves.toBeNull();
    expect(lists).toBe(6);
    expect(lines.at(-1)).toBe("handover: GMI did not list this account's FluffyBots, so no older home is taken");
  });

  it("uses FLUFFYBOT_HANDOVER_FROM when it names an https address", async () => {
    const never: typeof fetch = async () => { throw new Error("no request expected"); };
    await expect(homeToAdopt({ FLUFFYBOT_HANDOVER_FROM: "https://Old.example/" }, fresh(), handover, () => {}, never)).resolves.toBe("https://old.example");
    await expect(homeToAdopt({ FLUFFYBOT_HANDOVER_FROM: "http://old.example" }, fresh(), handover, () => {}, never)).resolves.toBeNull();
  });
});

describe("leases an earlier container left", () => {
  const leaseOfThisProcess = (dataDir: string) => {
    const lease = acquireDataDirLease(dataDir);
    const record = JSON.parse(readFileSync(join(dataDir, "fluffybot-server.lease"), "utf8")) as Record<string, unknown>;
    lease.release();
    return record;
  };

  it("removes the lease a container that ended without shutting down left, so the next server starts", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "fluffybot-lease-"));
    const record = leaseOfThisProcess(dataDir);
    const gone = `${String(record.host)}-gone`;
    writeFileSync(join(dataDir, "openmausbot-server.lease"), JSON.stringify({ ...record, host: gone, boot: randomUUID(), pid: 4242, token: randomUUID() }));
    expect(() => acquireDataDirLease(dataDir)).toThrow(/another machine/);

    const lines: string[] = [];
    clearEarlierContainers(dataDir, (line) => lines.push(line));
    expect(lines).toEqual([`removed openmausbot-server.lease, left by container ${gone}`]);
    acquireDataDirLease(dataDir).release();
  });

  it("leaves the lease this container's own server holds", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "fluffybot-lease-"));
    const lease = acquireDataDirLease(dataDir);
    const lines: string[] = [];
    clearEarlierContainers(dataDir, (line) => lines.push(line));
    expect(lines).toEqual([]);
    expect(existsSync(join(dataDir, "fluffybot-server.lease"))).toBe(true);
    expect(lease.release()).toBe(true);
  });

  it("says so instead of stopping the start when the leases cannot be cleared", () => {
    const lines: string[] = [];
    clearEarlierContainers("/data/.fluffybot", (line) => lines.push(line), () => { throw new Error("EACCES"); });
    expect(lines).toEqual(["could not clear leases earlier containers left: EACCES"]);
  });

  it("clears only while it holds the data volume, and says why when it cannot", () => {
    const lines: string[] = [];
    expect(holdHome("/data", (line) => lines.push(line), () => ({ ok: true }))).toBe(true);
    expect(holdHome("/data", (line) => lines.push(line), () => ({ ok: false, busy: true, why: "another process holds it" }))).toBe(false);
    expect(holdHome("/data", (line) => lines.push(line), () => { throw new Error("ENOENT: /data"); })).toBe(false);
    expect(lines).toEqual([
      "the data volume is not locked (another process holds it), so a lease an earlier container left stays",
      "the data volume is not locked (ENOENT: /data), so a lease an earlier container left stays",
    ]);
  });
});

// A home is packed with GNU tar; the tar Windows ships is bsdtar.
describe.skipIf(process.platform === "win32")("a stop signal", () => {
  it("stops the writers, then backs up what they saved on the way out, before the launcher exits", async () => {
    const KEY = "gmi-test-key-0123456789";
    const root = mkdtempSync(join(tmpdir(), "fluffybot-stop-"));
    try {
      const stateDir = join(root, ".fluffybot", "fluffybot");
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(join(root, ".fluffybot", "bots.json"), "[]");
      const fake = createFakeAgentboxV2({ apiKey: KEY });
      let clock = Date.parse("2026-11-18T10:00:00Z");
      const homeBackup = createHomeBackup({
        root, stateDir, key: () => KEY, template: "fluffybot-desktop", log: () => undefined, now: () => clock, sleep: async (ms) => { clock += ms; },
        client: (apiKey) => new AgentboxV2Client({ apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {}, retryDelaysMs: [] }),
      });
      homeBackup.start();
      const order: string[] = [];
      const writer = { stop: async () => { order.push("writers"); writeFileSync(join(root, ".fluffybot", "bots.json"), "[{\"id\":\"saved-on-the-way-out\"}]"); } };
      const edge = { stop: async () => { order.push("edge"); } };
      await stopAll(() => writer.stop(), [edge], homeBackup);
      const backups = [...fake.snapshots.values()].filter((snapshot) => snapshot.metadata.fluffybot_home_backup === "1");
      expect(backups).toHaveLength(1);
      expect(order).toContain("writers");
      expect(order).toContain("edge");

      const empty = mkdtempSync(join(tmpdir(), "fluffybot-after-stop-"));
      try {
        const restarted = createHomeBackup({
          root: empty, stateDir: join(empty, ".fluffybot", "fluffybot"), key: () => KEY, template: "fluffybot-desktop", log: () => undefined,
          now: () => clock, sleep: async (ms) => { clock += ms; },
          client: (apiKey) => new AgentboxV2Client({ apiKey, baseUrl: FAKE_V2_BASE, fetch: fake.fetch, sleep: async () => {}, retryDelaysMs: [] }),
        });
        expect(await restarted.restoreIfEmpty()).toBe("restored");
        expect(readFileSync(join(empty, ".fluffybot", "bots.json"), "utf8")).toContain("saved-on-the-way-out");
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops the writers alone when there is no home backup", async () => {
    let stopped = 0;
    await stopAll(async () => { stopped += 1; }, [], null);
    expect(stopped).toBe(1);
  });
});

describe("reportUnlinkedComputers", () => {
  const serve = (body: unknown, status = 200): typeof fetch => async (input) => {
    expect(String(input)).toBe("http://127.0.0.1:8799/api/computers/boxes");
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };

  it("names this FluffyBot's cloud computers that belong to no bot after a restore, since GMI bills them", async () => {
    const lines: string[] = [];
    await reportUnlinkedComputers("8799", (line) => lines.push(line), serve({ configured: true, available: true, instances: [
      { boxId: "sb-1", name: "fluffybot-abc-bot1-111111", orphaned: false },
      { boxId: "sb-2", name: "fluffybot-abc-newbot-222222", orphaned: true },
    ] }));
    expect(lines).toEqual([
      "home backup: 1 cloud computer belongs to no bot (made after the restored backup, or left by a deleted bot) and still bills: fluffybot-abc-newbot-222222 (sb-2); delete it under Settings, Cloud desktops",
    ]);
  });

  it("says nothing when every computer has its bot, and says why when it cannot tell", async () => {
    const lines: string[] = [];
    await reportUnlinkedComputers("8799", (line) => lines.push(line), serve({ configured: true, available: true, instances: [{ boxId: "sb-1", name: "x", orphaned: false }] }));
    await reportUnlinkedComputers("8799", (line) => lines.push(line), serve({ configured: false, available: false, instances: [] }));
    expect(lines).toEqual([]);
    await reportUnlinkedComputers("8799", (line) => lines.push(line), serve({ configured: true, available: false, problem: "GMI did not answer", instances: [] }));
    await reportUnlinkedComputers("8799", (line) => lines.push(line), serve({ error: "nope" }, 500));
    expect(lines).toEqual([
      "home backup: could not check for cloud computers that belong to no bot: GMI did not answer",
      "home backup: could not check for cloud computers that belong to no bot: the server answered 500",
    ]);
  });
});
