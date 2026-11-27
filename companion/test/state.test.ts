import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { adoptLegacyDataDir } from "../src/state.ts";

const roots: string[] = [];
function root(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fluffybot-companion-state-")));
  roots.push(dir);
  return dir;
}
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("the companion's own folder", () => {
  it("takes over the folder an earlier version kept the paired phones in, leaving a link at the old path", () => {
    const home = root();
    mkdirSync(join(home, ".openmausbot-companion"));
    writeFileSync(join(home, ".openmausbot-companion", "devices.json"), '{"devices":[]}');
    adoptLegacyDataDir(join(home, ".fluffybot-companion"));
    expect(readFileSync(join(home, ".fluffybot-companion", "devices.json"), "utf8")).toBe('{"devices":[]}');
    expect(lstatSync(join(home, ".openmausbot-companion")).isSymbolicLink()).toBe(true);
  });

  it("is left alone when the new folder exists or another folder is named", () => {
    const home = root();
    mkdirSync(join(home, ".openmausbot-companion"));
    mkdirSync(join(home, ".fluffybot-companion"));
    adoptLegacyDataDir(join(home, ".fluffybot-companion"));
    adoptLegacyDataDir(join(home, "rig"));
    expect(lstatSync(join(home, ".openmausbot-companion")).isDirectory()).toBe(true);
  });
});
