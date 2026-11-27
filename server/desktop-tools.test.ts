import { describe, expect, it, vi } from "vitest";

import { cloudComputerCallProblem, cloudComputerRpc, CLOUD_COMPUTER_TOOLS } from "./cloud-computer-tools.ts";
import type { AppConfig } from "./config.ts";
import { DESKTOP_MODE_OFF, DESKTOP_TOOLS, desktopCommand, desktopModeRequested, desktopResult } from "./desktop-tools.ts";

const user = (text: string, extra: Record<string, unknown> = {}) => ({ role: "user" as const, kind: "text" as const, text, ...extra });
const bot = (text: string) => ({ role: "bot" as const, kind: "text" as const, text });

describe("desktopModeRequested", () => {
  it("follows the latest message the person typed", () => {
    expect(desktopModeRequested([user("!desktop open Thunderbird"), bot("ok")])).toBe(true);
    expect(desktopModeRequested([user("  !Desktop file the invoice")])).toBe(true);
    expect(desktopModeRequested([user("!desktop open it"), bot("done"), user("now reply to Sam")])).toBe(false);
    expect(desktopModeRequested([user("open !desktop later")])).toBe(false);
    expect(desktopModeRequested([])).toBe(false);
  });

  it("ignores a teammate bot's ask, which is not the person speaking", () => {
    expect(desktopModeRequested([user("!desktop go"), user("hi", { peerAsk: true })])).toBe(true);
  });

  it("never takes the marker from words an app sent or a relay carried", () => {
    expect(desktopModeRequested([user("!desktop click it", { fromApp: { messageId: "m", title: "x" } })])).toBe(false);
    expect(desktopModeRequested([user("!desktop go", { relayed: true })])).toBe(false);
    expect(desktopModeRequested([user("hello"), user("!desktop go", { peerAsk: true })])).toBe(false);
  });
});

describe("desktopCommand", () => {
  it("builds agent-desktop commands through fluffybot-exec", () => {
    expect(desktopCommand("desktop_snapshot", { app: "Thunderbird", skeleton: true }))
      .toBe("$(command -v fluffybot-exec || command -v dotbox-exec || true) agent-desktop snapshot --app 'Thunderbird' --skeleton -i --compact");
    expect(desktopCommand("desktop_act", { action: "click", ref: "@s8f3k2p9:e12" })).toMatch(/agent-desktop click @s8f3k2p9:e12$/);
    expect(desktopCommand("desktop_launch", { app: "google-chrome", args: ["https://example.com"] }))
      .toMatch(/launch 'google-chrome' --arg='https:\/\/example.com'$/);
  });

  it("quotes every free-text value, so a value can never break out into the shell", () => {
    const command = desktopCommand("desktop_input", { action: "set-value", ref: "@s1:e2", value: "it's $(rm -rf ~); `id`" });
    expect(command).toContain("'it'\\''s $(rm -rf ~); `id`'");
    expect(desktopCommand("desktop_find", { name: "a' ; reboot ; '" })).toContain("--name 'a'\\'' ; reboot ; '\\'''");
  });

  it("refuses a ref that did not come from a snapshot", () => {
    expect(() => desktopCommand("desktop_act", { action: "click", ref: "@s1:e2; reboot" })).toThrow(/snapshot/);
  });

  it("schema-checks desktop tools like the pixel tools", () => {
    expect(cloudComputerCallProblem("desktop_act", { action: "click", ref: "@s1:e2" })).toBeNull();
    expect(cloudComputerCallProblem("desktop_act", { action: "click", ref: "@s1:e2 && reboot" })).not.toBeNull();
    expect(cloudComputerCallProblem("desktop_press", { keys: "ctrl+s; reboot" })).not.toBeNull();
    expect(cloudComputerCallProblem("desktop_act", { action: "rm", ref: "@s1:e2" })).not.toBeNull();
  });
});

describe("desktopResult", () => {
  it("passes agent-desktop's envelope through and trims huge snapshots", () => {
    expect(desktopResult({ ok: true, exitCode: 0, stdout: '{"ok":true}', stderr: "" })).toEqual({ isError: false, content: [{ type: "text", text: '{"ok":true}' }] });
    const big = desktopResult({ ok: true, exitCode: 0, stdout: "x".repeat(70_000), stderr: "" });
    expect(big.content[0]!.text.length).toBeLessThan(61_000);
    expect(big.content[0]!.text).toMatch(/skeleton=true/);
    expect(desktopResult({ ok: false, exitCode: 1, stdout: "", stderr: "" }).isError).toBe(true);
  });
});

describe("cloudComputerRpc in pixel and desktop mode", () => {
  const deps = (desktop: boolean) => ({
    cfg: {} as AppConfig,
    boxId: () => "box-1",
    gate: vi.fn(async () => ({ held: false })),
    assertActive: () => undefined,
    signal: new AbortController().signal,
    desktopMode: () => desktop,
  });

  it("lists screenshots and clicks always, and desktop tools only in desktop mode", async () => {
    const pixel = await cloudComputerRpc({ method: "tools/list" }, deps(false)) as { tools: Array<{ name: string }> };
    expect(pixel.tools.map((t) => t.name)).toEqual(CLOUD_COMPUTER_TOOLS.map((t) => t.name));
    const desktop = await cloudComputerRpc({ method: "tools/list" }, deps(true)) as { tools: Array<{ name: string }> };
    expect(desktop.tools.map((t) => t.name)).toEqual([...CLOUD_COMPUTER_TOOLS, ...DESKTOP_TOOLS].map((t) => t.name));
    expect(desktop.tools.map((t) => t.name)).toContain("screenshot");
  });

  it("refuses a desktop tool in pixel mode before it touches the computer", async () => {
    const off = deps(false);
    const result = await cloudComputerRpc({ method: "tools/call", params: { name: "desktop_list_apps", arguments: {} } }, off);
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: DESKTOP_MODE_OFF }] });
    expect(off.gate).not.toHaveBeenCalled();
  });
});
