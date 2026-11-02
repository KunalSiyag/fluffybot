#!/usr/bin/env node
// Renders the Dotbox PNG icons in public/ from public/app-icon.svg (the full-bleed tile). Rerun after changing it:
//
//   node scripts/render-dotbox-icons.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const tile = readFileSync(join(publicDir, "app-icon.svg"), "utf8");
// iOS rounds the home-screen icon itself and paints transparent corners black, so its icon is square.
const square = tile.replace(/ rx="\d+"/, "");

for (const [file, svg, size] of [
  ["favicon-32.png", tile, 32],
  ["apple-touch-icon.png", square, 180],
  ["app-icon-192.png", tile, 192],
  ["app-icon-512.png", tile, 512],
]) {
  const png = new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
  writeFileSync(join(publicDir, file), png);
  console.log(`${file} ${size}x${size}`);
}
