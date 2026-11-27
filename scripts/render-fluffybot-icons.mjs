#!/usr/bin/env node
// Renders every FluffyBot icon from public/app-icon.svg (the full-bleed tile). Rerun after changing it:
//
//   node scripts/render-fluffybot-icons.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tile = readFileSync(join(root, "public/app-icon.svg"), "utf8");
const body = tile.slice(tile.indexOf("<defs>"), tile.lastIndexOf("</svg>"));
const wrap = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${inner}</svg>`;

// iOS rounds the home-screen icon itself and paints transparent corners black, so its icon is square.
const square = tile.replace(/(<rect width="100" height="100") rx="[\d.]+"/, "$1");
if (square === tile) throw new Error("public/app-icon.svg has no rounded tile to square off");
// macOS draws no mask: the tile sits on Apple's icon grid, 824 of 1024 points, with clear margins.
const inset = wrap(`<g transform="translate(100 100) scale(${824 / 1024})">${body}</g>`);
// Android's launcher crops an adaptive icon's foreground to its middle two thirds.
const foreground = wrap(`<g transform="translate(212 212) scale(${600 / 1024})">${body}</g>`);

const png = (svg, size) => new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
const write = (path, data) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
  console.log(path);
};

for (const [path, svg, size] of [
  ["public/favicon-32.png", tile, 32],
  ["public/apple-touch-icon.png", square, 180],
  ["public/app-icon-192.png", tile, 192],
  ["public/app-icon-512.png", tile, 512],
  ["electron/resources/app-icon.png", tile, 512],
  ["build/icon-1024.png", inset, 1024],
  ["apps/phone/assets/icon.png", square, 1024],
  ["apps/phone/assets/adaptive-icon.png", foreground, 1024],
  ["apps/phone/assets/splash-icon.png", inset, 512],
]) write(path, png(svg, size));

// The iconset Apple's iconutil reads, kept beside the .icns built from the same images below.
const iconset = [[16, 1], [16, 2], [32, 1], [32, 2], [64, 2], [128, 1], [128, 2], [256, 1], [256, 2], [512, 1], [512, 2]];
for (const [points, scale] of iconset) {
  write(`build/icon.iconset/icon_${points}x${points}${scale === 2 ? "@2x" : ""}.png`, png(inset, points * scale));
}

// An .icns is "icns" + total length, then one entry per size: a four-letter type, the entry's length, a PNG.
const icnsEntries = [["icp4", 16], ["icp5", 32], ["icp6", 64], ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024], ["ic11", 32], ["ic12", 64], ["ic13", 256], ["ic14", 512]]
  .map(([type, size]) => {
    const image = png(inset, size);
    const head = Buffer.alloc(8);
    head.write(type, 0, "latin1");
    head.writeUInt32BE(image.length + 8, 4);
    return Buffer.concat([head, image]);
  });
const icnsHead = Buffer.alloc(8);
icnsHead.write("icns", 0, "latin1");
icnsHead.writeUInt32BE(8 + icnsEntries.reduce((total, entry) => total + entry.length, 0), 4);
write("build/icon.icns", Buffer.concat([icnsHead, ...icnsEntries]));

// An .ico is a directory of PNG images; Windows draws no mask, so it takes the full tile. A size of 256 is written 0.
const icoImages = [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, image: png(tile, size) }));
const icoHead = Buffer.alloc(6);
icoHead.writeUInt16LE(1, 2);
icoHead.writeUInt16LE(icoImages.length, 4);
let offset = 6 + 16 * icoImages.length;
const icoDirectory = icoImages.map(({ size, image }) => {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size === 256 ? 0 : size, 0);
  entry.writeUInt8(size === 256 ? 0 : size, 1);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(image.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += image.length;
  return entry;
});
write("build/icon.ico", Buffer.concat([icoHead, ...icoDirectory, ...icoImages.map(({ image }) => image)]));
