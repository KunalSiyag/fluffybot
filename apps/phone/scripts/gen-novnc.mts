import { build, type Plugin } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const phone = join(here, "..");
const repo = join(phone, "..", "..");
const novnc = join(repo, "node_modules", "@novnc", "novnc");
const output = join(phone, "src", "computer", "novnc.generated.ts");
const viewerEntry = join(phone, "src", "computer", "page", "viewer.ts");
const check = process.argv.includes("--check");

const { version } = JSON.parse(readFileSync(join(novnc, "package.json"), "utf8")) as { version: string };
const pakoLicense = readFileSync(join(novnc, "vendor", "pako", "LICENSE"), "utf8").trim();

const banner = `/*!
 * noVNC ${version} (https://github.com/novnc/noVNC)
 * Copyright (C) The noVNC authors (see AUTHORS in @novnc/novnc).
 * The noVNC core library is licensed under the Mozilla Public License 2.0:
 * https://www.mozilla.org/MPL/2.0/ . Its unmodified source is the npm package
 * @novnc/novnc@${version}. core/crypto/des.js keeps its own BSD-style notice
 * below; vendor/pako is distributed under the following MIT license:
 *
${pakoLicense.split("\n").map((line) => ` * ${line}`.trimEnd()).join("\n")}
 */`;

const keepNotices: Plugin = {
  name: "keep-novnc-notices",
  setup(builder) {
    builder.onLoad({ filter: /[\\/]@novnc[\\/]novnc[\\/].*\.js$/ }, (args) => ({
      contents: readFileSync(args.path, "utf8").replace(/^\s*\/\*(?!!)/, "/*!"),
      loader: "js",
    }));
  },
};

const result = await build({
  stdin: {
    contents: `import RFB from "@novnc/novnc";\nimport { startViewer } from ${JSON.stringify(viewerEntry)};\nstartViewer(RFB);\n`,
    resolveDir: repo,
    sourcefile: "fluffybot-viewer.ts",
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  minify: true,
  charset: "ascii",
  legalComments: "eof",
  target: ["es2022", "chrome90", "safari15"],
  banner: { js: banner },
  plugins: [keepNotices],
  logLevel: "warning",
});

const script = result.outputFiles[0]!.text
  .replace(/<\/script/gi, "<\\/script")
  .replace(/<!--/g, "<\\x21--");

const source = `export const VIEWER_SCRIPT = ${JSON.stringify(script)};\n`;

if (check) {
  let current = "";
  try {
    current = readFileSync(output, "utf8");
  } catch {
    // missing counts as stale
  }
  if (current !== source) {
    console.error("src/computer/novnc.generated.ts is stale: run node --experimental-strip-types scripts/gen-novnc.mts");
    process.exit(1);
  }
  console.log("novnc.generated.ts is current");
} else {
  writeFileSync(output, source);
  console.log(`noVNC ${version} viewer: ${(script.length / 1024).toFixed(1)} KiB`);
}
