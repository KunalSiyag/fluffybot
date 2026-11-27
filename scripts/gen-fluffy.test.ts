import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { expect, it } from "vitest";

it("keeps the phone's copy of shared/fluffy.ts and the logo files current", () => {
  const checked = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(import.meta.dirname, "gen-fluffy.mjs"), "--check"], { encoding: "utf8" });
  expect(checked.stderr).toBe("");
  expect(checked.status).toBe(0);
});
