import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/** Files in the bundler's entry list that are not programs reading their own settings. */
const NOT_PROGRAMS = new Set([
  // worker threads get the environment of the server that starts them
  "message-search.worker.ts", "workspace-backup.worker.ts",
  // modules the packaged smoke probes import
  "proxy-paths.ts", "local-computer.ts",
  // reads no setting
  "bot-box/box-bridge.ts",
  // the container image's programs, which adopt the old names themselves
  "cloud-home-start.ts", "fluffybot-launcher.ts", "agentbox/main.ts", "instabox/main.ts",
]);

function serverEntryPoints(): string[] {
  const source = readFileSync(join(ROOT, "scripts", "bundle-server.mjs"), "utf8");
  const list = /const ENTRY_POINTS = \[([\s\S]*?)\];/.exec(source)?.[1] ?? "";
  return [...list.matchAll(/"([^"]+\.ts)"/g)].map((match) => match[1]!).filter((entry) => !NOT_PROGRAMS.has(entry));
}

function firstImport(file: string): string | undefined {
  return /^import\s+(?:[^"';]*?from\s+)?["']([^"']+)["'];?$/m.exec(readFileSync(file, "utf8"))?.[1];
}

describe("old setting names at a program's start", () => {
  it("every program loads legacy-env before any module that may read a setting", () => {
    const programs = [
      ...serverEntryPoints().map((entry) => join(ROOT, "server", entry)),
      join(ROOT, "scripts", "mcp-server.ts"),
      join(ROOT, "server", "discord-bridge", "main.ts"),
    ];
    expect(programs.length).toBeGreaterThan(15);
    for (const program of programs) {
      const expected = relative(dirname(program), join(ROOT, "server", "legacy-env.ts")).replaceAll("\\", "/");
      expect(firstImport(program), relative(ROOT, program)).toBe(expected.startsWith(".") ? expected : `./${expected}`);
    }
    for (const program of ["companion/src/index.ts", "connector/src/main.ts"]) expect(firstImport(join(ROOT, program)), program).toBe("./legacy-env.ts");
  });

  it("a data folder set under an old name is the one the server's configuration uses, and the old name is gone", () => {
    const env: Record<string, string | undefined> = { ...process.env, OMB_DATA_DIR: "/srv/old-name-data", OMB_PORT: "8123" };
    delete env.FLUFFYBOT_DATA_DIR;
    delete env.FLUFFYBOT_PORT;
    const probe = [
      'await import("./server/legacy-env.ts");',
      'const { DATA_DIR } = await import("./server/config.ts");',
      "console.log(JSON.stringify({ DATA_DIR, port: process.env.FLUFFYBOT_PORT, old: Object.keys(process.env).filter((name) => name.startsWith(\"OMB_\")) }));",
    ].join("\n");
    const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", probe], { cwd: ROOT, env, encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout.trim().split("\n").at(-1)!)).toEqual({ DATA_DIR: "/srv/old-name-data", port: "8123", old: [] });
  });
});
