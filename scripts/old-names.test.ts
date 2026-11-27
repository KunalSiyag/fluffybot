import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

const OLD_NAME = /dotbox|openmaus|mausbot|(?<![a-z0-9])(?:omb|ogb|maus)(?![a-z])/gi;

/**
 * Files that hold old names on purpose, each with why. Code that can import reads old names from shared/legacy-names.ts;
 * these are the registry itself, the upstream's attribution, and files in formats that cannot import it.
 */
const HOLDERS: Readonly<Record<string, string>> = {
  "shared/legacy-names.ts": "the registry of old names",
  "docs/fluffybot/BRANDING.md": "the record of what was renamed and what still reads the old names",
  "LICENSE": "the upstream's licence",
  "NOTICE": "the upstream's attribution",
  "compose.yaml": "settings from an older .env, and the volume names existing installs have",
  "compose.fluffybot.yml": "settings from an older .env, and the volume names existing installs have",
  "deploy/podman/compose.yaml": "settings from an older .env, and the volume names existing installs have",
  "deploy/fluffybot/entrypoint.sh": "moves an older box's data folder and reads its settings",
  "deploy/fluffybot/Caddyfile": "serves the handover address older boxes call",
  "sandbox/Dockerfile": "the command and folder names older servers and Templates call",
  "sandbox/rootfs/usr/local/bin/fluffybot-entrypoint": "settings a Template made for an older image passes",
  "build/linux-after-install.sh": "removes what the package installed under its earlier names",
  "connector/install.sh": "finds what an older connector installed",
  "electron-builder.yml": "the link schemes older links use, and build outputs under earlier names it leaves out",
  "electron/preload.cjs": "a sandboxed preload cannot import; preload.node-test checks its alias against the registry",
  "docs/fluffybot/DEPLOY.md": "how a box takes over from one released under the earlier name",
  "deploy/local/README.md": "the volume names and settings existing installs have",
};
const SKIPPED = /(^|\/)(third_party|licenses|node_modules|package-fixtures)\/|\.generated\.|\.test\.|\.node-test\.|(^|\/)(e2e|testing|fixtures)\/|^apps\/phone\/scripts\/test-|^scripts\/(old-names\.test\.ts|capture-companion-fixtures\.mjs)$|^docs\/superpowers\//;

/** Text that names something we do not own and must not rename: the upstream's service addresses, release assets and licence-key format. */
const NOT_OURS = [
  /[\w-]*openmausbot\.com\b/gi,
  /[\w-]*mausbot\.(?:si|page)\b/gi,
  /MAUSBOT_SI\b/g,
  /omb-cloud-staging\.fly\.dev/g,
  /ghcr\.io\/milind-soni\/[\w./-]+/g,
  /github\.com\/milind-soni\/[\w./#-]+/g,
  /[\w-]+\.milindsoni201\.workers\.dev/g,
  /\d-omb\.\d+/g,
  /licenses\/OpenMausBot-(?:LICENSE|NOTICE)\.txt/g,
  /(?:open)?mausbot\\\.(?:com|si|page)/gi,
  /\bomb1\.[\w.]+/g,
];

/** Labels existing encrypted data was made with (see shared/legacy-names.ts), which scripts that check backups spell out. */
const FROZEN = /OMB-WORKSPACE-1|DBXHOME1|dotbox home backup|omb-install:v1|\/var\/lib\/dotbox-home-backup/g;

/** Words in other languages that happen to spell an old name. */
const WORDS: Record<string, RegExp> = { "src/locales/de.json": /\bMaus\b/g };

function files(): string[] {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8" });
  return [...new Set(listed.split("\0").filter(Boolean))].filter((file) => !Object.hasOwn(HOLDERS, file) && !SKIPPED.test(file));
}

it("never points at a fluffybot domain, since none is ours", () => {
  const found = files().flatMap((file) => {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      return [];
    }
    return [...text.matchAll(/fluffybot(?:\\{1,2})?\.(?:com|si|page|dev|io|ai|net|org)(?![\w-])/gi)].map((match) => `${file}: ${match[0]}`);
  });
  expect(found).toEqual([]);
});

it("names the product only as FluffyBot outside the registry of old names", () => {
  const found: string[] = [];
  for (const file of files()) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(ROOT, file));
    } catch {
      continue;
    }
    if (bytes.subarray(0, 8000).includes(0)) continue;
    bytes.toString("utf8").split("\n").forEach((line, index) => {
      const ours = [...NOT_OURS, FROZEN, ...(WORDS[file] ? [WORDS[file]] : [])].reduce((text, pattern) => text.replace(pattern, ""), line);
      for (const match of ours.matchAll(OLD_NAME)) found.push(`${file}:${index + 1}: ${match[0]}: ${line.trim().slice(0, 140)}`);
    });
  }
  expect(found).toEqual([]);
});
