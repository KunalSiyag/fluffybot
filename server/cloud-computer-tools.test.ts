// A loopback Boat stands in for the provider; the server's own account is the only credential used.
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "./config.ts";

const jpeg = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==";
let server: Server;
let tools: typeof import("./cloud-computer-tools.ts");
let holdCommand = false;
let commandStdout = "captured";
let commandStarted: (() => void) | undefined;
const calls: Array<{ path: string; body: any; authorization?: string }> = [];
const cfg: AppConfig = { box: { token: "synthetic-box-key" } } as AppConfig;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const path = req.url ?? "";
    calls.push({ path, body: body ? JSON.parse(body) : null, authorization: req.headers.authorization });
    if (path.endsWith("/commands")) {
      commandStarted?.();
      if (!holdCommand) res.end(JSON.stringify({ exitCode: 0, stdout: commandStdout, stderr: "" }));
      return;
    }
    if (path.includes("/artifacts?")) { res.end(Buffer.from(jpeg, "base64")); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind");
  vi.stubEnv("FLUFFYBOT_BOAT_API", `http://127.0.0.1:${address.port}`);
  vi.stubEnv("FLUFFYBOT_CLOUD_BOAT_TOKEN", undefined);
  tools = await import("./cloud-computer-tools.ts");
});
beforeEach(() => { calls.length = 0; holdCommand = false; commandStarted = undefined; commandStdout = "captured"; });
afterAll(async () => { vi.unstubAllEnvs(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });

const rpc = (request: unknown, gate: { held: boolean; reason?: "person"; blockedReason?: string } = { held: false }, signal = new AbortController().signal) => {
  let gated = 0;
  let checks = 0;
  const done = tools.cloudComputerRpc(request as never, {
    cfg, boxId: () => "bx_23456789", signal, owner: "bot-jobs",
    gate: async () => { gated++; return gate; },
    assertActive: () => { checks++; },
  });
  return { done, gated: () => gated, checks: () => checks };
};

describe("cloud computer tools", () => {
  it("lists the same pixel and browser tools for every engine", async () => {
    const listed = await rpc({ method: "tools/list", params: {} }).done as { tools: Array<{ name: string }> };
    expect(listed.tools.map(tool => tool.name)).toEqual([
      "screenshot", "get_screen_size", "click", "move", "drag", "type_text", "key_press", "scroll", "open_url", "exec", "exec_output",
      "browser_open", "browser_snapshot", "browser_click", "browser_fill", "browser_press", "browser_scroll", "browser_read", "browser_back",
    ]);
    expect(calls).toEqual([]);
  });

  it.each([
    ["click", { x: 3, y: 4, button: "right", count: 2 }, "click --repeat 2 --delay 100 3"],
    ["move", { x: 7, y: 8 }, "xdotool mousemove 7 8"],
    ["drag", { x: 1, y: 2, to_x: 3, to_y: 4 }, "mousedown 1 sleep 0.1 mousemove 3 4 sleep 0.1 mouseup 1"],
    ["scroll", { x: 4, y: 3, direction: "down", amount: 2 }, "click --repeat 2 --delay 80 5"],
    ["key_press", { key: "ctrl+l" }, "key --clearmodifiers"],
    ["type_text", { text: "Unicode: 日本語 ' $(echo unsafe)" }, "base64 -d | xclip"],
    ["open_url", { url: "https://example.com/?a='&b=2" }, "xdg-open"],
    ["exec", { command: "printf hello" }, Buffer.from("printf hello").toString("base64")],
    ["get_screen_size", {}, "getdisplaygeometry"],
  ] as const)("runs %s on the assigned Boat only, with the server's own account", async (name, args, expected) => {
    const call = rpc({ method: "tools/call", params: { name, arguments: args } });
    const result = await call.done as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    expect(result.isError).not.toBe(true);
    if (name === "open_url") expect(result.content[0].text).toContain("may still be loading");
    expect(call.gated()).toBe(1);
    expect(call.checks()).toBe(2);
    const showsScreen = !["exec", "get_screen_size"].includes(name);
    expect(result.content.map(part => part.type)).toEqual(showsScreen ? ["text", "image"] : ["text"]);
    expect(calls.map(entry => entry.path.split("?")[0])).toEqual(showsScreen
      ? ["/sandboxes/bx_23456789/commands", "/sandboxes/bx_23456789/commands", "/sandboxes/bx_23456789/artifacts"]
      : ["/sandboxes/bx_23456789/commands"]);
    if (showsScreen) expect(calls[1].body.command).toMatch(/^sleep \d\.\d\d; .*scrot/);
    expect(calls[0].body.command).not.toContain("--sync");
    expect(calls[0].authorization).toBe("Bearer synthetic-box-key");
    expect(calls[0].body.command).toContain("exec env -i");
    expect(calls[0].body.command).toContain(expected);
    expect(calls[0].body.command).not.toContain("synthetic-box-key");
    if (name === "type_text") expect(calls[0].body.command).not.toContain("$(echo unsafe)");
  });

  it("leaves a long command running as a job, keeps the computer awake for it, and reads it back with exec_output", async () => {
    commandStdout = "__FLUFFYBOT_JOB_RUNNING__\nUnpacking ffmpeg (7:6.1)...";
    const started = await rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "apt-get install -y ffmpeg" } } }).done as { content: Array<{ text: string }> };
    const job = /job ([a-f0-9]{12})/.exec(started.content[0]!.text)?.[1];
    expect(job).toBeDefined();
    expect(started.content[0]!.text).toContain("Unpacking ffmpeg");
    expect(calls[0]!.body.command).toContain("setsid nohup");
    expect(tools.cloudJobsRunning("bot-jobs")).toBe(true);

    commandStdout = "ffmpeg is already the newest version";
    const finished = await rpc({ method: "tools/call", params: { name: "exec_output", arguments: { job } } }).done as { isError?: boolean; content: Array<{ text: string }> };
    expect(finished.isError).not.toBe(true);
    expect(JSON.parse(finished.content[0]!.text)).toMatchObject({ ok: true, stdout: "ffmpeg is already the newest version" });
    expect(calls[1]!.body.command).toContain(`/tmp/fluffybot-jobs/${job}`);
    expect(tools.cloudJobsRunning("bot-jobs")).toBe(false);
  });

  it("refuses a job name that is not one exec gave", async () => {
    const result = await rpc({ method: "tools/call", params: { name: "exec_output", arguments: { job: "../../etc" } } }).done as { isError?: boolean };
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("returns native-size screenshots as MCP images", async () => {
    const result = await rpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }).done;
    expect(result).toEqual({ content: [{ type: "image", mimeType: "image/jpeg", data: Buffer.from(jpeg, "base64").toString("base64") }] });
    expect(calls[0].body.command).toContain("fluffybot-panel.jpg.model.jpg");
    expect(calls[0].body.command).not.toContain("-resize");
    expect(calls[1].path).toContain("fluffybot-panel.jpg.model.jpg");
  });

  it("takes a screenshot in one command when its inline frame checks out, and over HTTP when it does not", async () => {
    const frame = Buffer.from(jpeg, "base64");
    commandStdout = `captured\nfluffybot-frame:${frame.length}:${jpeg}\n`;
    const result = await rpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }).done;
    expect(result).toEqual({ content: [{ type: "image", mimeType: "image/jpeg", data: jpeg }] });
    expect(calls.map(entry => entry.path)).toEqual(["/sandboxes/bx_23456789/commands"]);
    expect(calls[0].body.command).toContain("base64 -w0");

    for (const broken of [`fluffybot-frame:${frame.length + 1}:${jpeg}`, `fluffybot-frame:${frame.length - 10}:${jpeg.slice(0, -20)}`, "fluffybot-frame:12:not base64!"]) {
      calls.length = 0;
      commandStdout = `captured\n${broken}\n`;
      expect(await rpc({ method: "tools/call", params: { name: "screenshot", arguments: {} } }).done).toEqual({ content: [{ type: "image", mimeType: "image/jpeg", data: jpeg }] });
      expect(calls.map(entry => entry.path.split("?")[0])).toEqual(["/sandboxes/bx_23456789/commands", "/sandboxes/bx_23456789/artifacts"]);
    }
  });

  it.each([
    ["browser_open", { url: "https://example.com/?q='x'" }, ["$(command -v fluffybot-browser || command -v dotbox-browser || true) about:blank", "agent-browser --cdp 9222 open 'https://example.com/?q='\\''x'\\'''", "snapshot -i -c"]],
    ["browser_snapshot", {}, ["agent-browser --cdp 9222 snapshot -i -c"]],
    ["browser_click", { ref: "e12" }, ["agent-browser --cdp 9222 click '@e12' && { agent-browser --cdp 9222 wait 300 >/dev/null; agent-browser --cdp 9222 wait --load domcontentloaded >/dev/null 2>&1; agent-browser --cdp 9222 snapshot -i -c; }"]],
    ["browser_click", { ref: "@e3" }, ["click '@e3'"]],
    ["browser_fill", { ref: "@e4", text: "it's $(rm -rf /)" }, ["fill '@e4' 'it'\\''s $(rm -rf /)'"]],
    ["browser_press", { key: "Control+a" }, ["press 'Control+a' && {", "snapshot -i -c; }"]],
    ["browser_scroll", { direction: "down" }, ["scroll down 600"]],
    ["browser_read", {}, ["get text body"]],
    ["browser_back", {}, ["agent-browser --cdp 9222 back && { agent-browser --cdp 9222 wait 300", "snapshot -i -c; }"]],
  ] as const)("runs %s through agent-browser on the cloud computer's Chrome", async (name, args, expected) => {
    commandStdout = "- link \"Learn more\" [ref=e1]\n";
    const result = await rpc({ method: "tools/call", params: { name, arguments: args } }).done;
    expect(result).toEqual({ isError: false, content: [{ type: "text", text: "- link \"Learn more\" [ref=e1]" }] });
    expect(calls.map(entry => entry.path)).toEqual(["/sandboxes/bx_23456789/commands"]);
    expect(calls[0].body.command).toContain("exec env -i");
    const wrapped = String(calls[0].body.command);
    const inner = wrapped.slice(wrapped.indexOf("/bin/bash -c '") + 14, -1).replaceAll("'\\''", "'");
    for (const part of expected) expect(inner).toContain(part);
  });

  it.each([
    ["a ref with shell syntax", "browser_click", { ref: "e1; reboot" }],
    ["a ref that is not a page ref", "browser_fill", { ref: "@s8f3k2p9:e12", text: "x" }],
    ["a key with shell syntax", "browser_press", { key: "Enter; reboot" }],
    ["a file URL", "browser_open", { url: "file:///etc/passwd" }],
    ["Reddit", "browser_open", { url: "https://www.reddit.com/" }],
  ])("refuses %s in a browser tool before the gate or the Boat", async (_label, name, args) => {
    const call = rpc({ method: "tools/call", params: { name, arguments: args } });
    expect(await call.done).toMatchObject({ isError: true });
    expect(call.gated()).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it.each([    ["a shell fragment in a coordinate", "click", { x: "1; touch marker", y: 4 }],
    ["a file URL", "open_url", { url: "file:///etc/passwd" }],
    ["an extra field", "move", { x: 1, y: 2, after: "rm -rf /" }],
    ["a key with shell syntax", "key_press", { key: "a; reboot" }],
    ["an unknown tool", "computer_exec", { command: "true" }],
    ["non-object arguments", "exec", "true"],
  ])("refuses %s before the control gate or the Boat", async (_label, name, args) => {
    const call = rpc({ method: "tools/call", params: { name, arguments: args } });
    const result = await call.done as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/input schema|Unknown cloud computer tool/);
    expect(call.gated()).toBe(0);
    expect(calls).toHaveLength(0);
    await expect(tools.runCloudComputerTool(cfg, "bx_23456789", name, args as never, new AbortController().signal))
      .resolves.toMatchObject({ isError: true });
    expect(calls).toHaveLength(0);
  });

  it("never opens Reddit in the cloud computer's browser, and says why, before the control gate or the Boat", async () => {
    const { REDDIT_REFUSAL } = await import("./browser/egress/reddit.ts");
    for (const url of ["https://www.reddit.com/r/test/", "http://old.reddit.com/", "https://i.redd.it/a.png", "https://reddit.app.link/x", "https://WWW.REDDIT.COM./"]) {
      const call = rpc({ method: "tools/call", params: { name: "open_url", arguments: { url } } });
      expect(await call.done, url).toEqual({ isError: true, content: [{ type: "text", text: REDDIT_REFUSAL }] });
      expect(call.gated()).toBe(0);
      await expect(tools.runCloudComputerTool(cfg, "bx_23456789", "open_url", { url }, new AbortController().signal))
        .resolves.toEqual({ isError: true, content: [{ type: "text", text: REDDIT_REFUSAL }] });
    }
    expect(calls).toHaveLength(0);
    await tools.runCloudComputerTool(cfg, "bx_23456789", "open_url", { url: "https://notreddit.com/" }, new AbortController().signal);
    expect(calls[0].body.command).toMatch(/xdg-open .*https:\/\/notreddit\.com\//);
  });

  it.each([
    ["a person holds control", { held: true, reason: "person" as const }, "A person has taken control of this computer"],
    ["another thread owns the seat", { held: true, blockedReason: "Another thread is using this computer." }, "Another thread is using this computer."],
    ["the hold has no reason", { held: true }, "could not confirm that this computer is free"],
  ])("performs nothing on the Boat when %s", async (_label, gate, text) => {
    const call = rpc({ method: "tools/call", params: { name: "click", arguments: { x: 3, y: 4 } } }, gate);
    const result = await call.done as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(text);
    expect(calls).toHaveLength(0);
  });

  it("acts on the Boat the gate started, read only once the gate let the call through", async () => {
    // A cloud computer mounted before it existed: the gate's claim creates
    // it, and only then is there a Boat to act on.
    let started: string | undefined;
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "get_screen_size", arguments: {} } }, {
      cfg, boxId: () => started, signal: new AbortController().signal,
      gate: async () => { started = "bx_3456789a"; return { held: false }; }, assertActive: () => {},
    }) as { isError?: boolean };
    expect(result.isError).not.toBe(true);
    expect(calls.map(entry => entry.path)).toEqual(["/sandboxes/bx_3456789a/commands"]);
  });

  it("performs nothing when the gate let a call through and no Boat landed", async () => {
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "exec", arguments: { command: "true" } } }, {
      cfg, boxId: () => null, signal: new AbortController().signal, gate: async () => ({ held: false }), assertActive: () => {},
    }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: tools.CLOUD_COMPUTER_NOT_READY }] });
    expect(calls).toHaveLength(0);
  });

  it("stops when the turn's capability is gone, before and after the Boat acts", async () => {
    const expired = () => { throw Object.assign(new Error("the internal turn capability has expired"), { status: 401 }); };
    await expect(tools.cloudComputerRpc({ method: "tools/list" }, {
      cfg, boxId: () => "bx_23456789", signal: new AbortController().signal, gate: async () => ({ held: false }), assertActive: expired,
    })).rejects.toThrow("expired");
    await expect(tools.cloudComputerRpc({ method: "tools/call", params: { name: "exec", arguments: { command: "true" } } }, {
      cfg, boxId: () => "bx_23456789", signal: new AbortController().signal, gate: async () => ({ held: false }), assertActive: expired,
    })).rejects.toThrow("expired");
    expect(calls).toHaveLength(0);
    await expect(rpc({ method: "resources/read" }).done).rejects.toMatchObject({ status: 400 });
  });

  it("aborts an in-flight Boat command without retrying it", async () => {
    holdCommand = true;
    const started = new Promise<void>(resolve => { commandStarted = resolve; });
    const abort = new AbortController();
    const running = rpc({ method: "tools/call", params: { name: "exec", arguments: { command: "printf fixture" } } }, { held: false }, abort.signal).done;
    const rejected = expect(running).rejects.toThrow();
    await started;
    abort.abort();
    await rejected;
    expect(calls.filter(entry => entry.path.endsWith("/commands"))).toHaveLength(1);
    server.closeAllConnections();
  });

  it("answers within its call budget, the gate's wait included, when the Boat holds a command", async () => {
    holdCommand = true;
    const started = Date.now();
    const result = await tools.cloudComputerRpc({ method: "tools/call", params: { name: "exec", arguments: { command: "sleep 600" } } }, {
      cfg, boxId: () => "bx_23456789", signal: new AbortController().signal, budgetMs: 600, assertActive: () => {},
      gate: async () => { await new Promise(resolve => setTimeout(resolve, 300)); return { held: false }; },
    });
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: tools.CLOUD_COMPUTER_LATE }] });
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(calls.filter(entry => entry.path.endsWith("/commands"))).toHaveLength(1);
    server.closeAllConnections();
  });
});
