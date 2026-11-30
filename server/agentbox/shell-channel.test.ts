import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { startAdapter } from "./adapter.ts";
import { AGENTD_SOURCE } from "./agentd.ts";
import type { AgentboxSandbox } from "./client.ts";
import { ChannelLost, openAgentChannel, type AgentChannel, type ShellConnect } from "./shell-channel.ts";

// The helper runs each command with /bin/bash, as it has in a bot's Linux computer; a Windows host has none.
const runsBash = it.skipIf(process.platform === "win32");

const dir = mkdtempSync(join(tmpdir(), "agentd-"));
const helper = join(dir, "agentd.cjs");
writeFileSync(helper, AGENTD_SOURCE);

/** The helper over plain pipes; `echo` copies every sent byte back first, as a PTY with echo on would. */
function localShell(children: ChildProcess[], { echo = false } = {}): ShellConnect {
  return async (handlers) => {
    const child = spawn(process.execPath, [helper], { stdio: ["pipe", "pipe", "inherit"] });
    children.push(child);
    child.stdout!.on("data", (chunk: Buffer) => handlers.onData(chunk.toString("latin1")));
    child.on("exit", () => handlers.onClose());
    return {
      send: (data) => {
        if (echo) handlers.onData(`${data}\r\n`);
        child.stdin!.write(data);
      },
      close: () => child.kill("SIGKILL"),
    };
  };
}

describe("agent channel", () => {
  const children: ChildProcess[] = [];
  const channels: AgentChannel[] = [];
  const open = async (options: { echo?: boolean; onLost?: () => void; pingIntervalMs?: number } = {}) => {
    const channel = await openAgentChannel({ connect: localShell(children, options), launchCommand: "stty -echo; exec node agentd", ...options });
    channels.push(channel);
    return channel;
  };

  afterEach(() => {
    for (const channel of channels.splice(0)) channel.close();
    for (const child of children.splice(0)) child.kill("SIGKILL");
  });

  runsBash("runs commands with their output, exit code and Unicode intact, several at once, through PTY echo", async () => {
    const channel = await open({ echo: true });
    const [first, second, failing] = await Promise.all([
      channel.exec("printf 'héllo 日本'; printf warn >&2", { maxMs: 10_000 }),
      channel.exec("sleep 0.2; echo second", { maxMs: 10_000 }),
      channel.exec("exit 7", { maxMs: 10_000 }),
    ]);
    expect(first).toEqual({ exitCode: 0, stdout: "héllo 日本", stderr: "warn", stdoutTruncated: false, stderrTruncated: false, timedOut: false });
    expect(second.stdout).toBe("second\n");
    expect(failing.exitCode).toBe(7);
  });

  runsBash("answers soon after a command exits even when it left a process holding its output", async () => {
    const channel = await open();
    const started = Date.now();
    const result = await channel.exec("(sleep 30) & echo held", { maxMs: 10_000 });
    expect(result.stdout).toBe("held\n");
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  runsBash("kills a command on abort and reports a timeout past maxMs", async () => {
    const channel = await open();
    const abort = new AbortController();
    const running = channel.exec(`sleep 30; touch ${join(dir, "survived")}`, { maxMs: 60_000, signal: abort.signal });
    setTimeout(() => abort.abort(), 100);
    await expect(running).rejects.toThrow();
    const late = await channel.exec("sleep 30", { maxMs: 200 });
    expect(late).toMatchObject({ exitCode: 124, timedOut: true });
    expect((await channel.exec(`sleep 0.3; test -e ${join(dir, "survived")} && echo yes || echo no`, { maxMs: 5_000 })).stdout).toBe("no\n");
  });

  it("reads small files and says why it will not read others", async () => {
    const channel = await open();
    const file = join(dir, "frame.bin");
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0, 1, 2, 0xff, 0xd9]));
    expect(await channel.read(file, { maxBytes: 100 })).toEqual({ ok: true, data: Buffer.from([0xff, 0xd8, 0, 1, 2, 0xff, 0xd9]) });
    expect(await channel.read(file, { maxBytes: 3 })).toMatchObject({ ok: false, code: "too_large" });
    expect(await channel.read(join(dir, "missing"), { maxBytes: 100 })).toMatchObject({ ok: false, code: "not_found" });
  });

  runsBash("fails in-flight requests as possibly run, and later ones as never sent, once the shell drops", async () => {
    let lost = 0;
    const channel = await open({ onLost: () => { lost += 1; } });
    const running = channel.exec("sleep 30", { maxMs: 60_000 });
    setTimeout(() => children[0].kill("SIGKILL"), 100);
    const error = await running.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChannelLost);
    expect((error as ChannelLost).sent).toBe(true);
    expect(channel.alive).toBe(false);
    expect(lost).toBe(1);
    const after = await channel.exec("true", { maxMs: 1_000 }).catch((caught: unknown) => caught);
    expect(after).toBeInstanceOf(ChannelLost);
    expect((after as ChannelLost).sent).toBe(false);
  });

  it("gives up when the helper never greets", async () => {
    const silent: ShellConnect = async () => ({ send: () => {}, close: () => {} });
    await expect(openAgentChannel({ connect: silent, launchCommand: "x", helloTimeoutMs: 100 })).rejects.toThrow("did not start");
  });
});

describe("adapter over the agent channel", () => {
  const TOKEN = "adapter-test-token-0123456789";
  const BOX = "bx_23456789";
  const children: ChildProcess[] = [];
  const calls: string[] = [];
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    for (const child of children.splice(0)) child.kill("SIGKILL");
    calls.length = 0;
  });

  async function start({ openShellFails = false } = {}) {
    const sandbox: AgentboxSandbox = { id: "sbx-1", status: "running", task_status: "running", metadata: { fluffybot: "1", boat_id: BOX, boat_name: "bot" } };
    const client = {
      getAgent: async () => ({ id: "t", slug: "t", idc: "x", runtime: "sandbox", template_build_status: "ready" }),
      launch: async () => { throw new Error("unused"); },
      getSandbox: async () => { calls.push("getSandbox"); return sandbox; },
      listSandboxes: async () => ({ items: [sandbox], total: 1, page: 1, page_size: 5 }),
      deleteSandbox: async () => {},
      pause: async () => { calls.push("pause"); return { state: "pausing" }; },
      resume: async () => ({ state: "running" }),
      execute: async (_id: string, command: string) => { calls.push(`execute ${command}`); return { accepted: false, execution: { status: "succeeded", exit_code: 0, stdout: "via-exec\n" } }; },
      getExecution: async () => { throw new Error("unused"); },
      cancelExecution: async () => { throw new Error("unused"); },
      uploadFile: async (_id: string, path: string) => { calls.push(`upload ${path}`); return []; },
      downloadFile: async (_id: string, path: string) => { calls.push(`download ${path}`); return Buffer.from("via-http"); },
      openShell: async () => {
        calls.push("openShell");
        if (openShellFails) throw new Error("no shell here");
        return { url: "wss://sandbox.example/shell/connect", token: "data-plane-token" };
      },
      closeShell: async () => { calls.push("closeShell"); },
    };
    const started = await startAdapter({
      client, token: TOKEN, agent: "t", port: 0, pollIntervalMs: 5, shellChannel: true,
      shellConnect: (url, token) => {
        calls.push(`connect ${url} ${token}`);
        return localShell(children);
      },
      warmCommand: `touch ${join(dir, "warmed")}`,
    });
    close = () => new Promise((resolve) => {
      started.adapter.close();
      started.server.closeAllConnections();
      started.server.close(() => resolve());
    });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${started.url}/api/v1${path}`, {
        method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    };
    return { adapter: started.adapter, call };
  }

  runsBash("opens a channel once a computer reads ready, then runs commands and small reads without per-call Agentbox requests", async () => {
    const { adapter, call } = await start();
    expect(JSON.parse((await call("GET", `/sandboxes/${BOX}`)).text).sandbox.state).toBe("ready");
    await adapter.settle();
    expect(calls).toEqual(["getSandbox", "closeShell", expect.stringMatching(/^upload \/tmp\/fluffybot-agentd-[0-9a-f]{12}\.cjs$/), "openShell", "connect wss://sandbox.example/shell/connect data-plane-token"]);
    expect(adapter.snapshot().channels).toEqual(["sbx-1"]);
    calls.length = 0;

    const ran = await call("POST", `/sandboxes/${BOX}/commands`, { command: "echo via-channel; exit 3" });
    expect(JSON.parse(ran.text)).toMatchObject({ ok: true, status: "failed", exitCode: 3, stdout: "via-channel\n", stderr: "" });
    const file = join(dir, "artifact.jpg");
    writeFileSync(file, "small frame");
    expect((await call("GET", `/sandboxes/${BOX}/artifacts?path=${encodeURIComponent(file)}`)).text).toBe("small frame");
    expect(JSON.parse((await call("GET", `/sandboxes/${BOX}/files?path=${encodeURIComponent(file)}&encoding=utf8`)).text).content).toBe("small frame");
    expect((await call("GET", `/sandboxes/${BOX}/artifacts?path=${encodeURIComponent(join(dir, "nope"))}`)).status).toBe(404);
    const big = join(dir, "big.bin");
    writeFileSync(big, Buffer.alloc(2 * 1024 * 1024));
    expect((await call("GET", `/sandboxes/${BOX}/artifacts?path=${encodeURIComponent(big)}`)).text).toBe("via-http");
    expect(calls).toEqual(["getSandbox", `download ${big}`]);
    await expect.poll(() => existsSync(join(dir, "warmed"))).toBe(true);
  });

  it("falls back to the data-plane API when the channel drops, and drops the channel when the computer sleeps", async () => {
    const { adapter, call } = await start();
    await call("GET", `/sandboxes/${BOX}`);
    await adapter.settle();
    children[0].kill("SIGKILL");
    await expect.poll(() => adapter.snapshot().channels).toEqual([]);
    calls.length = 0;
    const ran = await call("POST", `/sandboxes/${BOX}/commands`, { command: "echo hi" });
    expect(JSON.parse(ran.text).stdout).toBe("via-exec\n");
    expect(calls[0]).toBe("getSandbox");
    expect(calls).toContain("execute echo hi");
    await adapter.settle();
    expect(adapter.snapshot().channels).toEqual(["sbx-1"]);
    expect((await call("POST", `/sandboxes/${BOX}/stop`)).status).toBe(200);
    expect(adapter.snapshot().channels).toEqual([]);
  });

  it("keeps using the data-plane API, and retries later, when no shell can be opened", async () => {
    const { adapter, call } = await start({ openShellFails: true });
    await call("GET", `/sandboxes/${BOX}`);
    await adapter.settle();
    calls.length = 0;
    expect(JSON.parse((await call("POST", `/sandboxes/${BOX}/commands`, { command: "echo hi" })).text).stdout).toBe("via-exec\n");
    await adapter.settle();
    expect(calls).toEqual(["getSandbox", "execute echo hi"]);
  });
});
