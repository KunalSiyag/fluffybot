import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { sandboxCommand, sandboxFolder, withLegacySandboxCommand } from "./sandbox-commands.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A computer's /usr/local/bin and /var, with the commands and folders given. */
function computer(commands: string[], folders: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "fluffybot-sandbox-commands-"));
  roots.push(root);
  mkdirSync(join(root, "bin"));
  for (const name of commands) {
    writeFileSync(join(root, "bin", name), `#!/bin/sh\necho "${name} $*"\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }
  for (const folder of folders) mkdirSync(join(root, "var", folder), { recursive: true });
  return root;
}

const sh = (root: string, script: string) =>
  spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", env: { PATH: `${join(root, "bin")}:/usr/bin:/bin` } }).stdout.trim();

// These lines run in a bot's Linux computer; a Windows host has no /bin/sh to run them on.
describe.skipIf(process.platform === "win32")("commands on a bot's computer", () => {
  it("runs the current command, and on a computer from a Dotbox image the dotbox- one", () => {
    expect(sh(computer(["fluffybot-exec", "dotbox-exec"]), `${sandboxCommand("exec")} agent-desktop`)).toBe("fluffybot-exec agent-desktop");
    expect(sh(computer(["dotbox-exec"]), `${sandboxCommand("exec")} agent-desktop`)).toBe("dotbox-exec agent-desktop");
    expect(sh(computer([]), `echo "[${sandboxCommand("exec")}]"`)).toBe("[]");
  });

  it("finds the state folder under /var/lib and the log folder under /var/log by either name", () => {
    const current = computer([], ["lib/fluffybot", "lib/dotbox"]);
    expect(sh(current, `echo ${sandboxFolder(join(current, "var", "lib"))}`)).toBe(join(current, "var", "lib", "fluffybot"));
    const older = computer([], ["log/dotbox"]);
    expect(sh(older, `echo ${sandboxFolder(join(older, "var", "log"))}`)).toBe(join(older, "var", "log", "dotbox"));
  });

  it("runs a configured fluffybot- command under its dotbox- name where only that exists", () => {
    const older = computer(["dotbox-desktop-start"]);
    expect(sh(older, withLegacySandboxCommand(join(older, "bin", "fluffybot-desktop-start")))).toBe("dotbox-desktop-start");
    const current = computer(["fluffybot-desktop-start", "dotbox-desktop-start"]);
    expect(sh(current, withLegacySandboxCommand(join(current, "bin", "fluffybot-desktop-start")))).toBe("fluffybot-desktop-start");
    expect(withLegacySandboxCommand("/usr/local/bin/dotbox-desktop-start")).toBe("/usr/local/bin/dotbox-desktop-start");
    expect(withLegacySandboxCommand("supervisorctl restart all")).toBe("supervisorctl restart all");
  });
});
