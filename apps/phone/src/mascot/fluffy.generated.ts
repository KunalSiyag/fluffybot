// Generated from shared/fluffy.ts by scripts/gen-fluffy.mjs. Edit that file, then run the script.
/**
 * Fluffy the puppy, the mascot. This file is the one drawing: the desktop, the phone app and the app icons each render
 * these shapes, on a 100-unit square.
 */

export const FLUFFY_VIEW_BOX = "0 0 100 100";

export const FLUFFYBOT_INDIGO = "#5B6CFF";

/** A bot's `color` id to the colour of its ears, collar and tile. `chrome`, the default bots' colour, is the brand. */
export const FLUFFY_COLORS: Record<string, string> = {
  chrome: FLUFFYBOT_INDIGO,
  green: "#2BB673",
  blue: "#4A8CF0",
  red: "#EE5F67",
  orange: "#F59A45",
  purple: "#9468E0",
  cyan: "#22B8D6",
  pink: "#F06AA3",
  yellow: "#E8B53A",
  teal: "#17B5A1",
  coral: "#F57A63",
  silver: "#9AA3B2",
};

export function fluffyColor(color: string | null | undefined): string {
  return (color && FLUFFY_COLORS[color]) || FLUFFYBOT_INDIGO;
}

export type FluffyEars = "floppy" | "long" | "perky" | "round" | "half";
export type FluffyMarking = "dot" | "none" | "blaze" | "mask";
export type FluffyCoat = "snow" | "night";

export interface FluffyLook {
  /** The name a person picks it by. */
  name: string;
  ears: FluffyEars;
  marking: FluffyMarking;
}

/** The looks a bot can wear, keyed by the `mascotBody` id a bot stores. */
export const FLUFFY_LOOKS = {
  cursor: { name: "Fluffy", ears: "floppy", marking: "dot" },
  blob: { name: "Snowy", ears: "floppy", marking: "none" },
  circle: { name: "Cub", ears: "round", marking: "none" },
  squircle: { name: "Patch", ears: "round", marking: "dot" },
  capsule: { name: "Spaniel", ears: "long", marking: "none" },
  drop: { name: "Blaze", ears: "long", marking: "blaze" },
  shield: { name: "Bandit", ears: "perky", marking: "mask" },
  hexagon: { name: "Scout", ears: "perky", marking: "none" },
  diamond: { name: "Comet", ears: "perky", marking: "blaze" },
  star: { name: "Flop", ears: "half", marking: "dot" },
} as const satisfies Record<string, FluffyLook>;

export type FluffyLookId = keyof typeof FLUFFY_LOOKS;

export function fluffyLook(id: string | null | undefined): FluffyLook {
  return (id && (FLUFFY_LOOKS as Record<string, FluffyLook>)[id]) || FLUFFY_LOOKS.cursor;
}

/** A bot's `mascotFaceColor`: "black" is the dark coat, anything else the white one. */
export function fluffyCoat(faceColor: string | null | undefined): FluffyCoat {
  return faceColor === "black" ? "night" : "snow";
}

export type FluffyMood = "idle" | "listening" | "thinking" | "working" | "happy" | "alert" | "sad" | "sleeping";
export type FluffyEyes = "open" | "happy" | "closed" | "wide";
export type FluffyMouth = "smile" | "grin" | "oh" | "flat" | "frown";

export interface FluffyPose {
  eyes: FluffyEyes;
  mouth: FluffyMouth;
  /** Degrees the head tilts, clockwise. */
  tilt: number;
  /** Degrees each ear swings out from its rest. */
  ears: number;
  /** Degrees the tail swings up from its rest. */
  tail: number;
  /** Where the eyes look, in units. */
  look: readonly [number, number];
}

export const FLUFFY_POSES: Record<FluffyMood, FluffyPose> = {
  idle: { eyes: "open", mouth: "smile", tilt: 0, ears: 0, tail: 0, look: [0, 0] },
  listening: { eyes: "open", mouth: "smile", tilt: -7, ears: 9, tail: 6, look: [0.6, -0.4] },
  thinking: { eyes: "open", mouth: "flat", tilt: 7, ears: 0, tail: 0, look: [1.8, -1.9] },
  working: { eyes: "open", mouth: "flat", tilt: 0, ears: 3, tail: 10, look: [0, 1.4] },
  happy: { eyes: "happy", mouth: "grin", tilt: 0, ears: 8, tail: 18, look: [0, 0] },
  alert: { eyes: "wide", mouth: "oh", tilt: -4, ears: 16, tail: 8, look: [0, -0.6] },
  sad: { eyes: "open", mouth: "frown", tilt: 3, ears: -8, tail: -12, look: [0, 1.8] },
  sleeping: { eyes: "closed", mouth: "flat", tilt: 4, ears: -6, tail: -12, look: [0, 0] },
};

/** The light of each mood, for the collar tag and the marks drawn around the figure. */
export const FLUFFY_MOOD_LIGHT: Record<FluffyMood, string> = {
  idle: "#FFD766",
  listening: "#8FD6FF",
  thinking: "#7DE3FF",
  working: "#7CF2A6",
  happy: "#FFB3D9",
  alert: "#FFC24A",
  sad: "#9AA3C7",
  sleeping: "#6B7096",
};

export type FluffyPaint =
  | "fur" | "bodyFur" | "rim" | "ear" | "earInner" | "mark" | "muzzle" | "ink" | "eyeRing" | "nose" | "blush"
  | "tongue" | "paw" | "line" | "collar" | "tag" | "tagDot" | "white" | "shadow";

interface Painted {
  fill?: FluffyPaint;
  stroke?: FluffyPaint;
  strokeWidth?: number;
  opacity?: number;
}
export type FluffyShape = Painted & (
  | { path: string }
  | { ellipse: readonly [cx: number, cy: number, rx: number, ry: number]; rotate?: number }
  | { rect: readonly [x: number, y: number, width: number, height: number, radius: number] }
);

export interface FluffyTones extends Record<Exclude<FluffyPaint, "fur" | "bodyFur">, string> {
  /** The fur gradient, from its highlight to its edge. */
  furStops: readonly [string, string, string];
  /** The tile behind a face, from its top-left to its bottom-right. */
  tile: readonly [string, string];
  /** The bot's own colour. */
  accent: string;
}

function mix(hex: string, toward: string, amount: number): string {
  const a = Number.parseInt(hex.slice(1), 16);
  const b = Number.parseInt(toward.slice(1), 16);
  const channel = (shift: number) => {
    const from = (a >> shift) & 0xff;
    const to = (b >> shift) & 0xff;
    return Math.round(from + (to - from) * amount).toString(16).padStart(2, "0");
  };
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

const NIGHT = "#141633";
const BLUSH = "#FF8FB3";

export function fluffyTones(color: string | null | undefined, coat: FluffyCoat = "snow"): FluffyTones {
  const accent = fluffyColor(color);
  const shared = {
    accent,
    blush: BLUSH,
    earInner: BLUSH,
    tongue: "#FF7A9C",
    collar: accent,
    tag: "#FFD766",
    tagDot: "#8A6500",
    white: "#FFFFFF",
    shadow: "#000000",
    tile: [mix(accent, "#ffffff", 0.3), mix(accent, "#0b0c2a", 0.16)] as const,
  };
  if (coat === "night") {
    return {
      ...shared,
      furStops: ["#5A5F86", "#383C5E", "#262943"],
      rim: "#1A1C30",
      ear: mix(accent, NIGHT, 0.15),
      mark: mix(accent, NIGHT, 0.05),
      muzzle: "#6A6F98",
      ink: "#0F1024",
      eyeRing: "#8E95C8",
      nose: "#0F1024",
      paw: "#6A6F98",
      line: "#1A1C30",
    };
  }
  const deep = mix(accent, NIGHT, 0.38);
  const rim = mix(accent, "#ffffff", 0.62);
  return {
    ...shared,
    furStops: ["#FFFFFF", mix(accent, "#ffffff", 0.94), mix(accent, "#ffffff", 0.8)],
    rim,
    ear: deep,
    mark: mix(deep, "#ffffff", 0.12),
    muzzle: "#FFF3E4",
    ink: "#1B1F4A",
    eyeRing: "#FFFFFF",
    nose: "#1B1F4A",
    paw: "#FFFFFF",
    line: rim,
  };
}

/** Where each fur gradient sits, in the units of the shapes it fills. */
export const FLUFFY_FUR = {
  fur: { cx: 40, cy: 36, r: 54 },
  bodyFur: { cx: 44, cy: 66, r: 34 },
} as const;

function mirrored(path: string): string {
  return path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_match, x: string, y: string) => `${Math.round((100 - Number(x)) * 100) / 100} ${y}`);
}

const EAR = {
  floppy: "M36 25.5 C29 17.5 15 20 11 33 C7.5 45.5 9 61.5 15.5 68.5 C20.5 74 27.5 70.5 28 62 C28.6 52 31 45 36 37 Z",
  long: "M36 25 C28 18 15 22 12 35 C9 50 9 70 14 79 C18.5 86 26.5 83 27.5 74 C28.5 62 31 48 36 37 Z",
  perky: "M24 40 C19 28 20 14 25.5 6.5 C27 4.5 29.5 4.8 31 6.8 C36 13.5 42 21 46 27 Z",
  round: "M17 31 C12 22 18 11 28 11 C37 11 42 18 41 26 C36 26 26 28 22 36 Z",
} as const;
const EAR_INNER: Partial<Record<keyof typeof EAR, string>> = {
  perky: "M27 33 C24.5 25 25 17 27.6 12.5 C31 17.5 35.5 23 39 28 Z",
  round: "M21.5 29 C19.5 23 23 16.5 28.5 16.5 C33 16.5 36 19.5 36.5 23.5 C32 24.5 26 26 23.5 31 Z",
};
/** Where an ear hangs from, which is the point it swings about. */
const EAR_ROOT: Record<keyof typeof EAR, readonly [number, number]> = {
  floppy: [33, 29],
  long: [33, 29],
  perky: [33, 30],
  round: [30, 28],
};

const SKULL: readonly FluffyShape[] = [
  { ellipse: [50, 50, 29.5, 25.5] },
  { ellipse: [24.6, 60, 7.4, 7.4] },
  { ellipse: [29.8, 67.6, 6.6, 6.6] },
  { ellipse: [75.4, 60, 7.4, 7.4] },
  { ellipse: [70.2, 67.6, 6.6, 6.6] },
  { path: "M41.5 28 C40 20.5 45 16.5 48.6 20.4 C50 14.6 57.4 15.4 57 21.6 C61.4 20 63 26 59.6 29 Z" },
];

const RIM_WIDTH = 2.6;

function outlined(shapes: readonly FluffyShape[], fill: FluffyPaint): FluffyShape[] {
  return [
    ...shapes.map((shape) => ({ ...shape, fill: "rim" as const, stroke: "rim" as const, strokeWidth: RIM_WIDTH })),
    ...shapes.map((shape) => ({ ...shape, fill })),
  ];
}

const MARKING: Record<FluffyMarking, readonly FluffyShape[]> = {
  none: [],
  dot: [{ ellipse: [62, 50.5, 10.8, 11.8], fill: "mark" }],
  mask: [{ ellipse: [38, 50.5, 10.8, 11.8], fill: "mark" }, { ellipse: [62, 50.5, 10.8, 11.8], fill: "mark" }],
  blaze: [{ path: "M50 24.5 C56 30 56.5 40 54.5 47 C53.5 51 46.5 51 45.5 47 C43.5 40 44 30 50 24.5 Z", fill: "mark", opacity: 0.9 }],
};

const EYE_X = [38, 62] as const;
const EYE_Y = 51;

const EYES: Record<FluffyEyes, readonly FluffyShape[]> = {
  open: EYE_X.flatMap((cx): FluffyShape[] => [
    { ellipse: [cx, EYE_Y, 6.3, 7.5], fill: "eyeRing" },
    { ellipse: [cx, EYE_Y, 5.4, 6.6], fill: "ink" },
    { ellipse: [cx + 1.7, EYE_Y - 2.7, 2.2, 2.2], fill: "white" },
    { ellipse: [cx - 1.9, EYE_Y + 2.6, 1.05, 1.05], fill: "white", opacity: 0.9 },
  ]),
  wide: EYE_X.flatMap((cx): FluffyShape[] => [
    { ellipse: [cx, EYE_Y - 0.4, 7, 8.3], fill: "eyeRing" },
    { ellipse: [cx, EYE_Y - 0.4, 6.1, 7.4], fill: "ink" },
    { ellipse: [cx + 1.9, EYE_Y - 3.3, 2.5, 2.5], fill: "white" },
    { ellipse: [cx - 2.1, EYE_Y + 2.6, 1.2, 1.2], fill: "white", opacity: 0.9 },
  ]),
  happy: EYE_X.map((cx): FluffyShape => ({ path: `M${cx - 5} 53 Q${cx} 45 ${cx + 5} 53`, stroke: "ink", strokeWidth: 2.8 })),
  closed: EYE_X.map((cx): FluffyShape => ({ path: `M${cx - 4.8} 51 Q${cx} 55.2 ${cx + 4.8} 51`, stroke: "ink", strokeWidth: 2.4 })),
};

const MOUTH: Record<FluffyMouth, readonly FluffyShape[]> = {
  smile: [{ path: "M45 66 Q47.6 69.2 50 66.4 Q52.4 69.2 55 66", stroke: "nose", strokeWidth: 1.8 }],
  grin: [
    { path: "M44.4 65.2 Q50 74.6 55.6 65.2 Z", fill: "nose" },
    { path: "M47 69 Q50 73.4 53 69 Q50 67.6 47 69 Z", fill: "tongue" },
  ],
  oh: [{ ellipse: [50, 67.6, 2.3, 2.7], fill: "nose" }],
  flat: [{ path: "M47.4 66.8 Q50 68 52.6 66.8", stroke: "nose", strokeWidth: 1.7 }],
  frown: [{ path: "M46 68.2 Q50 65 54 68.2", stroke: "nose", strokeWidth: 1.8 }],
};

const FACE: readonly FluffyShape[] = [
  { ellipse: [50, 63.5, 12.8, 9.2], fill: "muzzle" },
  { ellipse: [29.6, 61.6, 4.7, 3], fill: "blush", opacity: 0.72 },
  { ellipse: [70.4, 61.6, 4.7, 3], fill: "blush", opacity: 0.72 },
  { path: "M45.4 58.4 Q50 56.4 54.6 58.4 Q55.3 59.6 53.8 61.2 L51.5 63.3 Q50 64.4 48.5 63.3 L46.2 61.2 Q44.7 59.6 45.4 58.4 Z", fill: "nose" },
  { ellipse: [48.3, 58.9, 1.6, 0.8], fill: "white", opacity: 0.7 },
];

const TAIL_PATH = "M64 87 C74 86.5 80.5 80 81.5 71.5 C82 66.5 87 66 87.8 70.5 C89.4 80.5 80 92 66.5 93 Z";
const TORSO: readonly FluffyShape[] = [
  { ellipse: [32.4, 88.4, 8, 6.2] },
  { ellipse: [67.6, 88.4, 8, 6.2] },
  { path: "M50 54 C61 54 68.5 63 70.5 76 C72 86 68 94 60 94 L40 94 C32 94 28 86 29.5 76 C31.5 63 39 54 50 54 Z" },
];
const PAWS: readonly FluffyShape[] = [{ ellipse: [42.6, 91.6, 6.2, 4.2] }, { ellipse: [57.4, 91.6, 6.2, 4.2] }];

export interface FluffyEar {
  shapes: FluffyShape[];
  /** The point the ear swings about. */
  root: readonly [number, number];
}

export interface FluffyParts {
  shadow: FluffyShape[];
  tail: FluffyShape[];
  /** The point the tail wags about. */
  tailRoot: readonly [number, number];
  body: FluffyShape[];
  collar: FluffyShape[];
  /** The collar tag, which a renderer may light in the mood's colour. */
  tag: FluffyShape[];
  tagCentre: readonly [number, number];
  ears: readonly [FluffyEar, FluffyEar];
  head: FluffyShape[];
  eyes: Record<FluffyEyes, readonly FluffyShape[]>;
  mouth: Record<FluffyMouth, readonly FluffyShape[]>;
}

function ear(style: keyof typeof EAR, right: boolean): FluffyEar {
  const flip = (path: string) => (right ? mirrored(path) : path);
  const inner = EAR_INNER[style];
  const [x, y] = EAR_ROOT[style];
  return {
    shapes: [
      ...outlined([{ path: flip(EAR[style]) }], "ear"),
      ...(inner ? [{ path: flip(inner), fill: "earInner" as const, opacity: 0.75 }] : []),
    ],
    root: right ? [100 - x, y] : [x, y],
  };
}

/** The head is drawn about (50, 50); `FLUFFY_HEAD` says where each figure puts it. */
export function fluffyParts(look: Pick<FluffyLook, "ears" | "marking">): FluffyParts {
  const left = look.ears === "half" ? "perky" : look.ears;
  const right = look.ears === "half" ? "floppy" : look.ears;
  return {
    shadow: [{ ellipse: [50, 95.6, 25, 3.1], fill: "shadow", opacity: 0.2 }],
    tail: outlined([{ path: TAIL_PATH }], "ear"),
    tailRoot: [66, 90],
    body: [
      ...outlined(TORSO, "bodyFur"),
      { ellipse: [50, 80, 9.6, 10.6], fill: "muzzle" },
      ...PAWS.map((paw) => ({ ...paw, fill: "paw" as const, stroke: "line" as const, strokeWidth: 1.1 })),
      { path: "M40.8 90.6 L40.8 93 M44.4 90.6 L44.4 93 M55.6 90.6 L55.6 93 M59.2 90.6 L59.2 93", stroke: "line", strokeWidth: 1 },
    ],
    collar: [{ path: "M36 56.4 Q50 64.6 64 56.4 L64.8 61 Q50 69.4 35.2 61 Z", fill: "collar" }],
    tag: [
      { rect: [46.1, 63.2, 7.8, 7.8, 2.3], fill: "tag" },
      { ellipse: [50, 67.1, 1.65, 1.65], fill: "tagDot" },
    ],
    tagCentre: [50, 67.1],
    ears: [ear(left, false), ear(right, true)],
    head: [...outlined(SKULL, "fur"), ...MARKING[look.marking], ...FACE],
    eyes: EYES,
    mouth: MOUTH,
  };
}

/** Where the head sits: `figure` is the whole puppy sitting, `face` the head alone, as on a tile. */
export const FLUFFY_HEAD = {
  figure: { x: 50, y: 37, scale: 0.8 },
  face: { x: 50, y: 53, scale: 0.88 },
} as const;

export const FLUFFY_EYE_LINE = EYE_Y;

/** The corner radius of the tile behind a face, in units. */
export const FLUFFY_TILE_RADIUS = 28;

export function headTransform(layout: keyof typeof FLUFFY_HEAD): string {
  const { x, y, scale } = FLUFFY_HEAD[layout];
  return `translate(${x} ${y}) scale(${scale}) translate(-50 -50)`;
}

function paintOf(paint: FluffyPaint | undefined, tones: FluffyTones, id: string): string {
  if (!paint) return "none";
  if (paint === "fur" || paint === "bodyFur") return `url(#${id}-${paint})`;
  return tones[paint];
}

function shapeSvg(shape: FluffyShape, tones: FluffyTones, id: string): string {
  const paint = `fill="${paintOf(shape.fill, tones, id)}"`
    + (shape.stroke ? ` stroke="${paintOf(shape.stroke, tones, id)}" stroke-width="${shape.strokeWidth ?? 1}" stroke-linecap="round" stroke-linejoin="round"` : "")
    + (shape.opacity === undefined ? "" : ` opacity="${shape.opacity}"`);
  if ("path" in shape) return `<path d="${shape.path}" ${paint}/>`;
  if ("rect" in shape) {
    const [x, y, width, height, radius] = shape.rect;
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" ${paint}/>`;
  }
  const [cx, cy, rx, ry] = shape.ellipse;
  const turn = shape.rotate ? ` transform="rotate(${shape.rotate} ${cx} ${cy})"` : "";
  return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"${turn} ${paint}/>`;
}

export function fluffyDefs(tones: FluffyTones, id: string): string {
  const stops = tones.furStops.map((stop, index) => `<stop offset="${[0, 0.6, 1][index]}" stop-color="${stop}"/>`).join("");
  const fur = (name: keyof typeof FLUFFY_FUR) => {
    const { cx, cy, r } = FLUFFY_FUR[name];
    return `<radialGradient id="${id}-${name}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}">${stops}</radialGradient>`;
  };
  return fur("fur") + fur("bodyFur")
    + `<linearGradient id="${id}-tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${tones.tile[0]}"/><stop offset="1" stop-color="${tones.tile[1]}"/></linearGradient>`
    + `<radialGradient id="${id}-glow" cx="0.5" cy="0.56" r="0.5"><stop offset="0" stop-color="#ffffff" stop-opacity="0.26"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>`;
}

export interface FluffyDrawing {
  color?: string | null;
  coat?: FluffyCoat;
  look?: Pick<FluffyLook, "ears" | "marking">;
  mood?: FluffyMood;
  /** `tile` is the face on its tile, `face` the face alone, `figure` the whole puppy. */
  layout?: "tile" | "face" | "figure";
  /** The tile's corner radius in units; 0 for an icon the system masks itself. */
  radius?: number;
  /** A prefix that keeps this drawing's gradients apart from another's on the same page. */
  id?: string;
}

/** The markup inside an `<svg viewBox="0 0 100 100">`, with no motion. */
export function fluffyMarkup({ color, coat = "snow", look = FLUFFY_LOOKS.cursor, mood = "idle", layout = "tile", radius = FLUFFY_TILE_RADIUS, id = "fluffy" }: FluffyDrawing = {}): string {
  const tones = fluffyTones(color, coat);
  const parts = fluffyParts(look);
  const pose = FLUFFY_POSES[mood];
  const draw = (shapes: readonly FluffyShape[]) => shapes.map((shape) => shapeSvg(shape, tones, id)).join("");
  const head = `<g transform="${headTransform(layout === "figure" ? "figure" : "face")}">`
    + parts.ears.map((each) => draw(each.shapes)).join("") + draw(parts.head) + draw(parts.eyes[pose.eyes]) + draw(parts.mouth[pose.mouth]) + "</g>";
  const tile = layout === "tile"
    ? `<rect width="100" height="100" rx="${radius}" fill="url(#${id}-tile)"/><circle cx="50" cy="56" r="44" fill="url(#${id}-glow)"/>`
    : "";
  const body = layout === "figure" ? draw(parts.shadow) + draw(parts.tail) + draw(parts.body) + draw(parts.collar) + draw(parts.tag) : "";
  return `<defs>${fluffyDefs(tones, id)}</defs>${tile}${body}${head}`;
}

export function fluffySvg(drawing: FluffyDrawing = {}): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${FLUFFY_VIEW_BOX}">${fluffyMarkup(drawing)}</svg>`;
}
