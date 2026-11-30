import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { relayHome } from "../shared/gmi-fluffybot.ts";
import { createHandover, type Handover, HANDOVER_PATH, handoverOrigin } from "./fluffybot-handover.ts";

const OLD = "https://old.example";
const KEY = "gmi-key-of-the-owner";

const homes: string[] = [];
const open: Handover[] = [];

afterEach(() => {
  for (const handover of open.splice(0)) handover.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "fluffybot-handover-"));
  homes.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return { root, stateDir: join(root, ".fluffybot", "fluffybot") };
}

function writers() {
  return { start: vi.fn(), stop: vi.fn(async () => {}) };
}

async function serve(options: Partial<Parameters<typeof createHandover>[0]> & { root: string; stateDir: string }) {
  const handover = createHandover({ key: () => KEY, writers: writers(), log: () => {}, ...options });
  open.push(handover);
  await new Promise<void>((resolve) => handover.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(handover.server.address() as AddressInfo).port}`;
  return { handover, base };
}

/** The new FluffyBot reaches the old one's public address; here that is the old one's loopback port. */
const via = (base: string): typeof fetch => (url, init) => fetch(String(url).replace(OLD, base), init);

const fast = { sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 5)), retryMs: 5 };

describe("fluffybot handover", () => {
  it("moves the whole home to the new FluffyBot and leaves the old one stopped", async () => {
    const before = home({
      ".fluffybot/fluffybot/gmi-key": `${KEY}\n`,
      ".fluffybot/store.json": "{\"bots\":[\"a\"]}",
      ".claude/.credentials.json": "{\"signedIn\":true}",
    });
    const oldWriters = writers();
    const old = await serve({ ...before, writers: oldWriters });
    const after = home({ ".fluffybot/fluffybot/adapter-token": "fresh" });
    const next = createHandover({ ...after, key: () => KEY, writers: writers(), log: () => {}, fetcher: via(old.base), ...fast });
    open.push(next);

    await expect(next.adopt(OLD)).resolves.toBe("adopted");

    expect(readFileSync(join(after.root, ".fluffybot/store.json"), "utf8")).toBe("{\"bots\":[\"a\"]}");
    expect(readFileSync(join(after.root, ".claude/.credentials.json"), "utf8")).toBe("{\"signedIn\":true}");
    expect(existsSync(join(after.stateDir, "adapter-token"))).toBe(false);
    expect(existsSync(join(after.root, ".fluffybot-handover-incoming"))).toBe(false);
    expect(next.settled(OLD)).toBe(true);
    expect(next.status().adopted?.from).toBe(OLD);

    expect(oldWriters.stop).toHaveBeenCalledOnce();
    expect(oldWriters.start).not.toHaveBeenCalled();
    expect(old.handover.status().state).toBe("moved");
    const restarted = createHandover({ ...before, key: () => KEY, writers: writers(), log: () => {} });
    expect(restarted.moved()).toBe(true);
  });

  it("refuses every route but the status without this FluffyBot's key", async () => {
    const before = home({ ".fluffybot/fluffybot/gmi-key": KEY });
    const oldWriters = writers();
    const old = await serve({ ...before, writers: oldWriters });

    expect((await fetch(`${old.base}${HANDOVER_PATH}`)).status).toBe(200);
    for (const [method, route] of [["POST", "/check"], ["POST", "/export"], ["POST", "/done"], ["POST", "/cancel"], ["PUT", "/import"]]) {
      const answer = await fetch(`${old.base}${HANDOVER_PATH}${route}`, { method, headers: { authorization: "Bearer someone-else" } });
      expect(answer.status).toBe(401);
    }
    const throttled = await fetch(`${old.base}${HANDOVER_PATH}/check`, { method: "POST", headers: { authorization: `Bearer ${KEY}` } });
    expect(throttled.status).toBe(429);
    expect(oldWriters.stop).not.toHaveBeenCalled();
  });

  it("moves to a FluffyBot on a newer key of the same GMI account, asking GMI about the address it was reached at", async () => {
    const asked: Array<[string, string | null]> = [];
    const before = home({ ".fluffybot/fluffybot/adapter-token": "old", ".fluffybot/store.json": "{\"bots\":[\"kept\"]}" });
    const old = await serve({
      ...before,
      key: () => "the-old-key-1234",
      sameAccount: async (key, origin) => { asked.push([key, origin]); return key === KEY; },
    });
    const after = home();
    const next = createHandover({ ...after, key: () => KEY, writers: writers(), log: () => {}, fetcher: via(old.base), ...fast });
    open.push(next);

    await expect(next.adopt(OLD)).resolves.toBe("adopted");
    expect(readFileSync(join(after.root, ".fluffybot/store.json"), "utf8")).toBe("{\"bots\":[\"kept\"]}");
    expect(asked.every(([key, origin]) => key === KEY && origin === old.base)).toBe(true);

    const stranger = await fetch(`${old.base}${HANDOVER_PATH}/check`, { method: "POST", headers: { authorization: "Bearer another-account-key" } });
    expect(stranger.status).toBe(401);
  });

  it("starts empty when the old FluffyBot runs on another key, and does not wait again after a restart", async () => {
    const old = await serve({ ...home({ ".fluffybot/fluffybot/gmi-key": KEY }), key: () => "a-different-key" });
    const after = home();
    const next = createHandover({ ...after, key: () => KEY, writers: writers(), log: () => {}, fetcher: via(old.base), ...fast, giveUpAfterMs: 50 });
    open.push(next);

    await expect(next.adopt(OLD)).resolves.toBe("fresh");
    expect(next.settled(OLD)).toBe(true);
    expect(JSON.parse(readFileSync(join(after.stateDir, "handover-gave-up.json"), "utf8")).error).toMatch(/different GMI key/);
  });

  it("does not unpack a web page from a FluffyBot that predates the handover", async () => {
    const after = home();
    const page: typeof fetch = async () => new Response("<!doctype html><title>FluffyBot</title>", { status: 200, headers: { "content-type": "text/html" } });
    const next = createHandover({ ...after, key: () => KEY, writers: writers(), log: () => {}, fetcher: page, ...fast, giveUpAfterMs: 30 });
    open.push(next);

    await expect(next.adopt(OLD)).resolves.toBe("fresh");
    expect(JSON.parse(readFileSync(join(after.stateDir, "handover-gave-up.json"), "utf8")).error).toMatch(/before updates kept your data/);
  });

  it("runs again when the new FluffyBot never confirms the move", async () => {
    const oldWriters = writers();
    const old = await serve({ ...home({ ".fluffybot/fluffybot/gmi-key": KEY }), writers: oldWriters, resumeAfterMs: 30 });

    const answer = await fetch(`${old.base}${HANDOVER_PATH}/export`, { method: "POST", headers: { authorization: `Bearer ${KEY}` } });
    expect(answer.headers.get("x-fluffybot-handover")).toBe("1");
    await answer.arrayBuffer();
    expect(old.handover.status().state).toBe("handed-over");

    await vi.waitFor(() => expect(oldWriters.start).toHaveBeenCalledOnce());
    expect(old.handover.status().state).toBe("serving");
  });

  it("takes a home sent by hand only while it waits for one", async () => {
    const target = await serve(home());
    const refused = await fetch(`${target.base}${HANDOVER_PATH}/import`, { method: "PUT", headers: { authorization: `Bearer ${KEY}` }, body: "x" });
    expect(refused.status).toBe(409);
  });

  it("takes the home of a box released as Dotbox: its handover address, its archive header and its folder names", async () => {
    const before = home({
      ".openmausbot/dotbox/gmi-key": `${KEY}\n`,
      ".openmausbot/dotbox/adapter-token": "old-token",
      ".openmausbot/store.json": "{\"bots\":[\"from dotbox\"]}",
      ".claude/.credentials.json": "{\"signedIn\":true}",
    });
    const asked: string[] = [];
    // The Dotbox release's handover, as its image served it: only under /dotbox/handover, its archive marked x-dotbox-handover.
    const dotbox: Server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      if (req.headers.authorization !== `Bearer ${KEY}` && req.url !== "/dotbox/handover") return void res.writeHead(401).end();
      if (req.method === "GET" && req.url === "/dotbox/handover") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: 1, instance: "old", state: "serving" }));
      if (req.method === "POST" && req.url === "/dotbox/handover/export") {
        res.writeHead(200, { "content-type": "application/gzip", "x-dotbox-handover": "1" });
        spawn("tar", ["-C", before.root, "-czf", "-", "."]).stdout.pipe(res);
        return;
      }
      if (req.method === "POST" && req.url === "/dotbox/handover/done") return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
      res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Dotbox</title>");
    });
    await new Promise<void>((resolve) => dotbox.listen(0, "127.0.0.1", resolve));
    try {
      const after = home({ ".fluffybot/fluffybot/handover-gave-up.json": "{}" });
      const next = createHandover({ ...after, key: () => KEY, writers: writers(), log: () => {}, ...fast,
        fetcher: via(`http://127.0.0.1:${(dotbox.address() as AddressInfo).port}`) });
      open.push(next);

      await expect(next.adopt(OLD)).resolves.toBe("adopted");
      expect(readFileSync(join(after.root, ".fluffybot/store.json"), "utf8")).toBe("{\"bots\":[\"from dotbox\"]}");
      expect(readFileSync(join(after.stateDir, "gmi-key"), "utf8")).toBe(`${KEY}\n`);
      expect(readFileSync(join(after.stateDir, "adapter-token"), "utf8")).toBe("old-token");
      expect(readFileSync(join(after.root, ".claude/.credentials.json"), "utf8")).toBe("{\"signedIn\":true}");
      expect(readlinkSync(join(after.root, ".openmausbot"))).toBe(process.platform === "win32" ? join(after.root, ".fluffybot") : ".fluffybot");
      expect(readlinkSync(join(after.root, ".fluffybot/dotbox"))).toBe(process.platform === "win32" ? join(after.root, ".fluffybot", "fluffybot") : "fluffybot");
      expect(readFileSync(join(after.root, ".openmausbot/dotbox/gmi-key"), "utf8")).toBe(`${KEY}\n`);
      expect(lstatSync(join(after.root, ".fluffybot")).isDirectory()).toBe(true);
      expect(next.status().adopted?.from).toBe(OLD);
      expect(asked).toEqual(["GET /fluffybot/handover", "GET /dotbox/handover", "POST /dotbox/handover/export", "POST /dotbox/handover/done"]);
    } finally {
      dotbox.close();
    }
  });

  it("answers at the address a box released as Dotbox calls, and marks its archive for either", async () => {
    const before = home({ ".fluffybot/fluffybot/gmi-key": KEY, ".fluffybot/store.json": "{}" });
    const old = await serve(before);
    expect(await (await fetch(`${old.base}/dotbox/handover`)).json()).toMatchObject({ version: 1, state: "serving" });
    expect((await fetch(`${old.base}/dotbox/handoverx`)).status).toBe(404);
    const answer = await fetch(`${old.base}/dotbox/handover/export`, { method: "POST", headers: { authorization: `Bearer ${KEY}` } });
    expect(answer.headers.get("x-fluffybot-handover")).toBe("1");
    expect(answer.headers.get("x-dotbox-handover")).toBe("1");
    await answer.arrayBuffer();
    expect(old.handover.status().state).toBe("handed-over");
  });

  it("accepts only an https origin as the old FluffyBot", () => {
    expect(handoverOrigin("https://Abc.gmi-serving.com/")).toBe("https://abc.gmi-serving.com");
    expect(handoverOrigin("http://abc.example")).toBeNull();
    expect(handoverOrigin("https://abc.example/path")).toBeNull();
    expect(handoverOrigin(undefined)).toBeNull();
  });
});

describe("a home carried across in parts", () => {
  const UNREACHABLE = "https://old-box.invalid";
  const nowhere: typeof fetch = async () => { throw new TypeError("fetch failed"); };

  it("arrives whole through the relay, a few megabytes a request, past a busy front door, and the old one stays stopped", async () => {
    const big = randomBytes(9 * 1024 * 1024);
    const before = home({ ".fluffybot/fluffybot/gmi-key": `${KEY}\n`, ".fluffybot/store.json": "{\"bots\":[\"a\"]}" });
    writeFileSync(join(before.root, ".fluffybot", "recording.bin"), big);
    const old = await serve({ ...before });
    const after = home();
    const next = await serve({ ...after, fetcher: nowhere, ...fast, giveUpAfterMs: 60_000 });
    const adopting = next.handover.adopt(UNREACHABLE);
    await vi.waitFor(() => expect(next.handover.status().state).toBe("adopting"));
    expect(next.handover.status().parts).toBe(true);

    const parts: number[] = [];
    let refusedOnce = false;
    const relay: typeof fetch = async (url, init) => {
      if (String(url).includes("/import/part")) {
        parts.push(Number(new URL(String(url)).searchParams.get("offset")));
        if (parts.length === 2 && !refusedOnce) {
          refusedOnce = true;
          return new Response(JSON.stringify({ error: "Request Timeout" }), { status: 408 });
        }
      }
      return fetch(url, init);
    };
    const progress: number[] = [];
    await expect(relayHome(old.base, next.base, KEY, relay, { onProgress: (bytes) => progress.push(bytes) })).resolves.toEqual({ ok: true });
    await expect(adopting).resolves.toBe("adopted");

    expect(readFileSync(join(after.root, ".fluffybot", "recording.bin")).equals(big)).toBe(true);
    expect(readFileSync(join(after.root, ".fluffybot/store.json"), "utf8")).toBe("{\"bots\":[\"a\"]}");
    expect(new Set(parts).size).toBeGreaterThanOrEqual(3);
    expect(parts[1], "the refused part was sent again from the same byte").toBe(parts[2]);
    expect(progress.at(-1)).toBeGreaterThan(9 * 1024 * 1024);
    expect(next.handover.status().adopted?.from).toBe(UNREACHABLE);
    expect(existsSync(join(after.root, ".fluffybot-handover-archive"))).toBe(false);
    expect(old.handover.status().state).toBe("moved");
  });

  it("takes a part sent again once, refuses one that skips ahead, and refuses a finish that is short", async () => {
    const after = home();
    const next = await serve({ ...after, fetcher: nowhere, ...fast, giveUpAfterMs: 60_000 });
    void next.handover.adopt(UNREACHABLE);
    await vi.waitFor(() => expect(next.handover.status().state).toBe("adopting"));
    const put = (offset: number, body: string) => fetch(`${next.base}${HANDOVER_PATH}/import/part?offset=${offset}`, { method: "PUT", headers: { authorization: `Bearer ${KEY}` }, body });
    expect(await (await put(0, "abcd")).json()).toEqual({ size: 4 });
    expect(await (await put(0, "abcd")).json(), "the first part again starts over").toEqual({ size: 4 });
    expect(await (await put(4, "efgh")).json()).toEqual({ size: 8 });
    expect(await (await put(4, "efgh")).json(), "a part whose answer was lost").toEqual({ size: 8 });
    const skipped = await put(20, "zz");
    expect(skipped.status).toBe(409);
    expect(await skipped.json()).toMatchObject({ size: 8 });
    const short = await fetch(`${next.base}${HANDOVER_PATH}/import/finish`, { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify({ bytes: 12 }) });
    expect(short.status).toBe(422);
    expect((await fetch(`${next.base}${HANDOVER_PATH}/import/part?offset=0`, { method: "PUT", body: "x" })).status, "never without the key").toBe(401);
  });

  it("says when its home came from a backup instead", async () => {
    const after = home();
    const next = await serve({ ...after });
    next.handover.noteRestored("2026-11-29T20:18:28.455Z");
    expect(next.handover.status().restored).toEqual({ at: "2026-11-29T20:18:28.455Z" });
  });
});
