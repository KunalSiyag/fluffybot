// shared/fluffy.ts is the one drawing of Fluffy. The phone app bundles only its own folder, so it gets a generated
// copy, and the logo files are drawn from the same shapes.
//   node --experimental-strip-types scripts/gen-fluffy.mjs           write the copy and the logo files
//   node --experimental-strip-types scripts/gen-fluffy.mjs --check   fail when one is stale
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { FLUFFYBOT_INDIGO, fluffyMarkup, fluffyTones } from "../shared/fluffy.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readWithLf = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const source = readWithLf(join(root, "shared/fluffy.ts"));
const header = "// Generated from shared/fluffy.ts by scripts/gen-fluffy.mjs. Edit that file, then run the script.\n";

const APP_ICON_RADIUS = (232 / 1024) * 100;

/** The full-bleed tile every app and web icon is rendered from (scripts/render-fluffybot-icons.mjs). */
function appIcon() {
  const markup = fluffyMarkup({ color: "chrome", layout: "tile", radius: APP_ICON_RADIUS, id: "fluffybot" });
  const end = markup.indexOf("</defs>") + "</defs>".length;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-labelledby="title desc">\n`
    + `  <title id="title">FluffyBot</title>\n  <desc id="desc">The FluffyBot app tile: Fluffy the puppy's face on indigo.</desc>\n`
    + `  ${markup.slice(0, end)}\n  <g transform="scale(10.24)">${markup.slice(end)}</g>\n</svg>\n`;
}

function mark() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="FluffyBot">${fluffyMarkup({ color: "chrome", layout: "tile", id: "fluffybot-mark" })}</svg>\n`;
}

/** The mark beside the name. The name's outlines are kept from the file as it stands; only the mark is redrawn. */
function wordmark(path, ground) {
  const current = readWithLf(join(root, path));
  const name = /<path transform="translate\(62 36\.37\)"[^>]*\/>/.exec(current)?.[0];
  if (!name) throw new Error(`${path} has lost the outlines of the name`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200.39 48" width="200.39" height="48" role="img" aria-label="FluffyBot">\n`
    + `  <title>FluffyBot</title>\n`
    + `  <desc>The FluffyBot mark and name, for ${ground} backgrounds. The name is Inter Display SemiBold, drawn as outlines.</desc>\n`
    + `  <g transform="scale(0.48)">${fluffyMarkup({ color: "chrome", layout: "tile", id: "fluffybot-logo" })}</g>\n`
    + `  ${name}\n</svg>\n`;
}

const tones = fluffyTones("chrome");
if (tones.accent !== FLUFFYBOT_INDIGO) throw new Error("the brand colour and the default bot colour have drifted apart");

const files = [
  ["apps/phone/src/mascot/fluffy.generated.ts", header + source],
  ["public/app-icon.svg", appIcon()],
  ["build/icon.svg", appIcon()],
  ["public/fluffybot-mark.svg", mark()],
  ["public/fluffybot-logo.svg", wordmark("public/fluffybot-logo.svg", "light")],
  ["public/fluffybot-logo-dark.svg", wordmark("public/fluffybot-logo-dark.svg", "dark")],
];

let stale = false;
for (const [path, content] of files) {
  const file = join(root, path);
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readWithLf(file);
    } catch {}
    if (current !== content) {
      stale = true;
      console.error(`${path} is stale: run node --experimental-strip-types scripts/gen-fluffy.mjs`);
    }
  } else {
    writeFileSync(file, content);
    console.log(`wrote ${path}`);
  }
}
if (stale) process.exit(1);
