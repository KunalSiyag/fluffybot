import { describe, expect, it } from "vitest";

import { cloudDesktopTarget } from "./desktop-viewer-targets.ts";

const connection = { port: 0, password: "secret" };

function target(bot: { computer?: string; cloudBackend?: string } | undefined, using: boolean, ownsTeamComputer = false) {
  const calls = { using: 0, resolve: 0 };
  const found = cloudDesktopTarget("cloud/bot1", bot, {
    ownsTeamComputer,
    usingCloud: async () => { calls.using += 1; return using; },
    resolve: async () => { calls.resolve += 1; return connection; },
  });
  return { found, calls };
}

describe("a bot's cloud desktop in the live viewer", () => {
  it("opens for a bot pinned to its cloud computer without asking what it is using", async () => {
    const { found, calls } = target({ computer: "cloud" }, false);
    await expect(found!.resolve()).resolves.toBe(connection);
    expect(calls).toEqual({ using: 0, resolve: 1 });
  });

  it("opens for the bot that owns a team computer", async () => {
    const { found } = target({}, false, true);
    await expect(found!.resolve()).resolves.toBe(connection);
  });

  it("opens for a bot on Auto while the computer it is using is its cloud desktop", async () => {
    const { found, calls } = target({}, true);
    await expect(found!.resolve()).resolves.toBe(connection);
    expect(calls).toEqual({ using: 1, resolve: 1 });
  });

  it("refuses a bot on Auto that is not using its cloud desktop, without touching the computer", async () => {
    const { found, calls } = target({}, false);
    await expect(found!.resolve()).rejects.toMatchObject({ status: 409 });
    expect(calls.resolve).toBe(0);
  });

  it("has no cloud desktop for a bot set to another computer, one on a VPS, or no bot", () => {
    expect(target({ computer: "vm" }, true).found).toBeUndefined();
    expect(target({ computer: "off" }, true).found).toBeUndefined();
    expect(target({ cloudBackend: "vps" }, true).found).toBeUndefined();
    expect(target(undefined, true).found).toBeUndefined();
  });
});
