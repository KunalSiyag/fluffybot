import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import "./legacy-env.ts";
import { DATA_DIR } from "./config.ts";

const ROOT = join(import.meta.dirname, "..");
const CHILD = "FLUFFYBOT_TEST_HOME_CHILD";

describe("a test's data folder", () => {
  it("is inside the throwaway home, and no setting under an old name is left to point it elsewhere", () => {
    expect(relative(homedir(), DATA_DIR).startsWith("..")).toBe(false);
    expect(Object.keys(process.env).filter((name) => /^(?:DOTBOX|OMB|OPENMAUSBOT|OGB|MAUSBOT|OPENMAUS)_/.test(name))).toEqual([]);
  });

  it.skipIf(process.env[CHILD] === "1")("stays there when the developer's shell names a real data folder the old ways", () => {
    const env: Record<string, string | undefined> = {
      ...process.env, [CHILD]: "1",
      OMB_DATA_DIR: "/nonexistent/real/.openmausbot", DOTBOX_DATA_DIR: "/nonexistent/real/a", OPENMAUSBOT_DATA_DIR: "/nonexistent/real/b",
      OMB_COMPANION_DIR: "/nonexistent/real/companion",
    };
    delete env.FLUFFYBOT_DATA_DIR;
    const run = spawnSync(process.execPath, [join(ROOT, "node_modules", "vitest", "vitest.mjs"), "run", "server/test-home.test.ts"], { cwd: ROOT, env, encoding: "utf8", timeout: 120_000 });
    expect(run.status, run.stdout + run.stderr).toBe(0);
  }, 130_000);
});
