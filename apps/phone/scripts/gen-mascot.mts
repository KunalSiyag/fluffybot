import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MASCOT_BODIES, DEFAULT_MASCOT_BODY } from "../../../shared/mascot-bodies.ts";
import { EXPRESSIONS, FACE_BOX, FACE_CENTRE } from "../../../src/components/cursor-face-data.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const mascotSource = readFileSync(join(repo, "src/lib/mascot.ts"), "utf8");
const avatarSource = readFileSync(join(repo, "src/components/CursorAvatar.tsx"), "utf8");

function block(source: string, start: RegExp): string {
  const match = source.match(start);
  if (!match || match.index === undefined) throw new Error(`missing ${start}`);
  const open = source.indexOf("{", match.index);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return source.slice(open, index + 1);
  }
  throw new Error(`unclosed ${start}`);
}

const colors = Object.fromEntries(
  [...block(mascotSource, /export const MAUS_COLORS = /).matchAll(/(\w+):\s*"(#[0-9A-Fa-f]{6})"/g)].map((m) => [m[1], m[2]]),
);
const chromeGradient = [...mascotSource.match(/CHROME_GRADIENT[^=]*=\s*\[([^\]]+)\]/)![1]!.matchAll(/"(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]);
const chromeEyes = mascotSource.match(/CHROME_EYES\s*=\s*"(#[0-9A-Fa-f]{6})"/)![1];
const idleExpression = Number(block(avatarSource, /export const POOLS = /).match(/idle:\s*\[\s*(\d+)/)![1]);

const ringPath = (ring: [number, number][]) =>
  `M${ring.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;

const bodies = Object.fromEntries(
  Object.values(MASCOT_BODIES).map((body) => [body.id, { fit: body.fit, body: body.body, anchor: body.anchor }]),
);

const data = {
  viewSpan: FACE_BOX + 30,
  faceCentre: FACE_CENTRE,
  defaultBody: DEFAULT_MASCOT_BODY,
  colors,
  chromeGradient,
  chromeEyes,
  eyes: EXPRESSIONS[idleExpression]!.map(ringPath),
  bodies,
};

writeFileSync(
  join(here, "..", "src", "mascot-data.generated.ts"),
  `export const MASCOT = ${JSON.stringify(data, null, 2)} as const;\n`,
);
console.log(`bodies: ${Object.keys(bodies).length}, colors: ${Object.keys(colors).length}, idle expression: ${idleExpression}`);
