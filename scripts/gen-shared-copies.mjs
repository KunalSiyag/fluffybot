// A few files in shared/ are needed by the desktop's main process, which loads plain JavaScript, by the phone app,
// which bundles only its own folder, and by the companion and the connector, which ship only their own src/ folder, so
// each gets a generated copy:
//   node scripts/gen-shared-copies.mjs           write the copies
//   node scripts/gen-shared-copies.mjs --check   fail when a copy is stale
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readWithLf = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const SOURCES = ["gmi-fluffybot", "brand", "legacy-names", "product-headers", "server-identity", "credentials", "team-map"];
const PHONE_ONLY_SOURCES = new Set(["team-map"]);
const NODE_PACKAGE_SOURCES = new Set(["brand", "legacy-names", "product-headers", "server-identity"]);
const IMPORT = /from "\.\/([\w-]+)\.ts"/g;

const copies = SOURCES.flatMap((name) => {
  const source = readWithLf(join(root, "shared", `${name}.ts`));
  const header = `// Generated from shared/${name}.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.\n`;
  const javascript = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: false },
  }).outputText;
  return [
    [`apps/phone/src/${name}.generated.ts`, header + source.replace(IMPORT, 'from "./$1.generated"')],
    ...(PHONE_ONLY_SOURCES.has(name) ? [] : [[`electron/${name}.generated.mjs`, header + javascript.replace(IMPORT, 'from "./$1.generated.mjs"')]]),
    ...(NODE_PACKAGE_SOURCES.has(name)
      ? ["companion", "connector"].map((pkg) => [`${pkg}/src/${name}.generated.ts`, header + source.replace(IMPORT, 'from "./$1.generated.ts"')])
      : []),
  ];
});

let stale = false;
for (const [path, content] of copies) {
  const file = join(root, path);
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readWithLf(file);
    } catch {}
    if (current !== content) {
      stale = true;
      console.error(`${path} is stale: run node scripts/gen-shared-copies.mjs`);
    }
  } else {
    writeFileSync(file, content);
    console.log(`wrote ${path}`);
  }
}
if (stale) process.exit(1);
