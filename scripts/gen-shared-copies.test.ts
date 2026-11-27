import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { expect, it } from "vitest";

it("keeps the desktop and phone copies of shared files current", () => {
  const checked = spawnSync(process.execPath, [join(import.meta.dirname, "gen-shared-copies.mjs"), "--check"], { encoding: "utf8" });
  expect(checked.stderr).toBe("");
  expect(checked.status).toBe(0);
});
