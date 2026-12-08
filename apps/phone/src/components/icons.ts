/**
 * FluffyBot icons: one set, drawn on a 24-unit grid with round 1.8-unit strokes. A name without `-outline` that has a
 * closed shape draws that shape tinted, so filled and outline variants stay one family.
 */
export type IconPart =
  | { d: string; fill?: boolean }
  | { circle: readonly [number, number, number]; fill?: boolean }
  | { rect: readonly [number, number, number, number, number]; fill?: boolean }
  | { dot: readonly [number, number, number] };

const d = (path: string, fill = false): IconPart => ({ d: path, fill });
const circle = (cx: number, cy: number, r: number, fill = false): IconPart => ({ circle: [cx, cy, r], fill });
const rect = (x: number, y: number, w: number, h: number, rx: number, fill = false): IconPart => ({ rect: [x, y, w, h, rx], fill });
const dot = (cx: number, cy: number, r = 1.15): IconPart => ({ dot: [cx, cy, r] });

function star(cx: number, cy: number, outer: number, inner: number, points: number, turn = -Math.PI / 2): string {
  let path = "";
  for (let index = 0; index < points * 2; index += 1) {
    const radius = index % 2 === 0 ? outer : inner;
    const angle = turn + (index * Math.PI) / points;
    path += `${index === 0 ? "M" : "L"}${(cx + Math.cos(angle) * radius).toFixed(2)} ${(cy + Math.sin(angle) * radius).toFixed(2)}`;
  }
  return `${path}Z`;
}

function gear(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  let path = "";
  const step = (Math.PI * 2) / teeth;
  for (let index = 0; index < teeth; index += 1) {
    const start = index * step;
    const corners = [
      [inner, start - step * 0.18],
      [outer, start - step * 0.12],
      [outer, start + step * 0.12],
      [inner, start + step * 0.18],
    ] as const;
    for (const [radius, angle] of corners) {
      path += `${path ? "L" : "M"}${(cx + Math.cos(angle) * radius).toFixed(2)} ${(cy + Math.sin(angle) * radius).toFixed(2)}`;
    }
  }
  return `${path}Z`;
}

const CIRCLE = circle(12, 12, 8.8, true);
const CLOUD = "M7 18.5h10.2a4.3 4.3 0 0 0 .7-8.55A6 6 0 0 0 6.3 11a3.8 3.8 0 0 0 .7 7.5Z";
const EYE = "M2.8 12S6.1 5.8 12 5.8 21.2 12 21.2 12 17.9 18.2 12 18.2 2.8 12 2.8 12Z";
const SLASH = "M4.2 4.2l15.6 15.6";
const DOC = "M13.8 3.5H7.6a2.1 2.1 0 0 0-2.1 2.1v12.8a2.1 2.1 0 0 0 2.1 2.1h8.8a2.1 2.1 0 0 0 2.1-2.1V8.2Z";
const PHONE = rect(7, 2.8, 10, 18.4, 2.6, true);
const MONITOR = rect(3, 4, 18, 12.5, 2.2, true);

const GLYPHS = {
  add: [d("M12 5v14M5 12h14")],
  "add-circle": [CIRCLE, d("M12 8v8M8 12h8")],
  "remove-circle": [CIRCLE, d("M8 12h8")],
  "alert-circle": [CIRCLE, d("M12 7.4v5.4"), dot(12, 16.3)],
  "information-circle": [CIRCLE, d("M12 11v5.4"), dot(12, 7.8)],
  "help-circle": [CIRCLE, d("M9.6 9.5a2.5 2.5 0 1 1 3.5 2.3c-.75.35-1.1.95-1.1 1.75v.35"), dot(12, 16.7)],
  "checkmark-circle": [CIRCLE, d("M8 12.3l2.8 2.8 5.3-5.5")],
  "close-circle": [CIRCLE, d("M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6")],
  "pause-circle": [CIRCLE, d("M10 9v6M14 9v6")],
  warning: [d("M10.3 4.9a2 2 0 0 1 3.4 0l7.2 12.6a2 2 0 0 1-1.7 3H4.8a2 2 0 0 1-1.7-3Z", true), d("M12 9.4v4.4"), dot(12, 16.8)],
  apps: [rect(4, 4, 6.6, 6.6, 2, true), rect(13.4, 4, 6.6, 6.6, 2, true), rect(4, 13.4, 6.6, 6.6, 2, true), rect(13.4, 13.4, 6.6, 6.6, 2, true)],
  archive: [rect(3.5, 4.5, 17, 4.6, 1.6, true), d("M5 9.1v8.8a2.1 2.1 0 0 0 2.1 2.1h9.8a2.1 2.1 0 0 0 2.1-2.1V9.1M10 13h4")],
  "arrow-undo": [d("M9 6 4.6 10.4 9 14.8M4.8 10.4h9.6a4.6 4.6 0 0 1 0 9.2H11")],
  "arrow-up": [d("M12 19.5v-15M6.2 10.3 12 4.5l5.8 5.8")],
  at: [circle(12, 12, 3.6), d("M15.6 9v4.2a2.5 2.5 0 0 0 5 0V12a8.6 8.6 0 1 0-3.3 6.8")],
  chatbubble: [d("M20 11.5a7.8 7.8 0 0 1-11.4 6.95L4 19.8l1.35-4.3A7.8 7.8 0 1 1 20 11.5Z", true)],
  chatbubbles: [d("M15.6 13.4a5.6 5.6 0 0 1-8.2 5L3.8 19.6l1.1-3.4a5.6 5.6 0 1 1 10.7-2.8Z", true), d("M9.4 6.2a6.3 6.3 0 0 1 10.9 4.6 6.2 6.2 0 0 1-.6 2.7l1 3.4-3.2-1")],
  checkmark: [d("M5 12.6l4.5 4.5L19 7.6")],
  "chevron-back": [d("M14.6 5.4 8 12l6.6 6.6")],
  "chevron-forward": [d("M9.4 5.4 16 12l-6.6 6.6")],
  "chevron-down": [d("M5.4 9.4 12 16l6.6-6.6")],
  "chevron-up": [d("M5.4 14.6 12 8l6.6 6.6")],
  checkbox: [rect(4.5, 4.5, 15, 15, 2.8, true), d("M8.4 12.2l2.6 2.6 4.8-5")],
  "radio-button-on": [circle(12, 12, 8.8), { dot: [12, 12, 4.4] }],
  "radio-button-off": [circle(12, 12, 8.8)],
  close: [d("M6.6 6.6l10.8 10.8M17.4 6.6 6.6 17.4")],
  cloud: [d(CLOUD, true)],
  "cloud-offline": [d(CLOUD, true), d(SLASH)],
  "code-slash": [d("M8 7.5 3.5 12 8 16.5M16 7.5l4.5 4.5L16 16.5M13.6 5l-3.2 14")],
  construct: [d("M14.6 4.1a4.6 4.6 0 0 0-4.4 6L4.6 15.7a1.95 1.95 0 0 0 2.75 2.75l5.6-5.6a4.6 4.6 0 0 0 6-4.4l-2.6 2.6-2.5-.6-.6-2.5Z", true)],
  copy: [rect(8.6, 8.6, 11.4, 11.4, 2.4, true), d("M15.4 8.6V6.4a2.4 2.4 0 0 0-2.4-2.4H6.4A2.4 2.4 0 0 0 4 6.4V13a2.4 2.4 0 0 0 2.4 2.4h2.2")],
  create: [d("M4.5 19.5l1-4.1L15.7 5.2a2 2 0 0 1 2.8 0l.3.3a2 2 0 0 1 0 2.8L8.6 18.5Z", true), d("M13.8 7.1l3.1 3.1")],
  crown: [d("M4.6 17.4 3.4 7.6l4.9 3.6L12 4.8l3.7 6.4 4.9-3.6-1.2 9.8Z", true), d("M5.4 20.4h13.2")],
  cube: [d("M12 3.4l7.6 4.3v8.6L12 20.6l-7.6-4.3V7.7Z", true), d("M4.8 7.9 12 12l7.2-4.1M12 12v8.3")],
  desktop: [MONITOR, d("M9 20.5h6M12 16.5v4")],
  laptop: [rect(5, 5, 14, 10, 2, true), d("M2.8 18.6h18.4")],
  document: [d(DOC, true), d("M13.8 3.5v4.7h4.7")],
  "document-text": [d(DOC, true), d("M13.8 3.5v4.7h4.7M8.8 12.6h6.4M8.8 16.1h4.4")],
  download: [d("M12 4v10.8M7.5 10.4 12 14.9l4.5-4.5M5 19.6h14")],
  "ellipsis-horizontal": [dot(6, 12, 1.7), dot(12, 12, 1.7), dot(18, 12, 1.7)],
  "extension-puzzle": [d("M10 4.6a2 2 0 1 1 4 0V6h3.4A1.6 1.6 0 0 1 19 7.6V11h-1.4a2 2 0 1 0 0 4H19v3.4a1.6 1.6 0 0 1-1.6 1.6H14v-1.4a2 2 0 1 0-4 0V20H6.6A1.6 1.6 0 0 1 5 18.4V15h1.4a2 2 0 1 0 0-4H5V7.6A1.6 1.6 0 0 1 6.6 6H10Z", true)],
  eye: [d(EYE, true), circle(12, 12, 3)],
  "eye-off": [d(EYE, true), circle(12, 12, 3), d(SLASH)],
  flag: [d("M5.6 20.8V4.6"), d("M5.6 4.8h11.2l-2.3 4.1 2.3 4.1H5.6", true)],
  "folder-open": [d("M3.6 17.6V6.6a2 2 0 0 1 2-2h3.7l2.1 2.2h6a2 2 0 0 1 2 2v1.6"), d("M3.6 18.4 6 12a1.7 1.7 0 0 1 1.6-1.1h13l-2.5 7.6a1.7 1.7 0 0 1-1.6 1.1H5.3a1.7 1.7 0 0 1-1.7-1.2Z", true)],
  "git-network": [circle(6, 6, 2.6, true), circle(18, 6, 2.6, true), circle(12, 18.4, 2.8, true), d("M8.2 7.4l2.6 8.6M15.8 7.4l-2.6 8.6M8.6 6h6.8")],
  locate: [circle(12, 12, 6.4), dot(12, 12, 2), d("M12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3")],
  globe: [CIRCLE, d("M3.4 12h17.2M12 3.2c2.5 2.5 3.6 5.5 3.6 8.8S14.5 18.3 12 20.8C9.5 18.3 8.4 15.3 8.4 12S9.5 5.7 12 3.2Z")],
  "hand-left": [d("M8 12.2V6.4a1.4 1.4 0 0 1 2.8 0v4.8V4.8a1.4 1.4 0 0 1 2.8 0v6.4V6a1.4 1.4 0 0 1 2.8 0v7.5V9.7a1.4 1.4 0 0 1 2.8 0v5.1a6.4 6.4 0 0 1-6.4 6.4h-.6a6 6 0 0 1-4.6-2.2L4.4 15a1.5 1.5 0 0 1 2.3-1.9L8 14.6Z", true)],
  "hardware-chip": [rect(6.4, 6.4, 11.2, 11.2, 2, true), rect(9.6, 9.6, 4.8, 4.8, 0.9), d("M9.6 3.6v2.8M14.4 3.6v2.8M9.6 17.6v2.8M14.4 17.6v2.8M3.6 9.6h2.8M3.6 14.4h2.8M17.6 9.6h2.8M17.6 14.4h2.8")],
  image: [rect(3.5, 5, 17, 14, 2.4, true), circle(9, 10, 1.6), d("M3.9 16.9l4.9-4.4 3.6 3.2 2.6-2.2 5.1 4.5")],
  images: [rect(7, 3.6, 13.6, 11.4, 2.2, true), d("M17.4 18.4v.2a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2v-8.2a2 2 0 0 1 2-2h1.6M7.4 13.2l3.6-3.1 2.7 2.4 2-1.6 4.9 4")],
  key: [circle(8, 15.6, 3.9, true), d("M10.8 12.8 19.6 4M16.4 7.2l2.6 2.6M13.9 9.7l2 2")],
  keypad: [dot(6, 5.5, 1.6), dot(12, 5.5, 1.6), dot(18, 5.5, 1.6), dot(6, 11.5, 1.6), dot(12, 11.5, 1.6), dot(18, 11.5, 1.6), dot(6, 17.5, 1.6), dot(12, 17.5, 1.6), dot(18, 17.5, 1.6)],
  layers: [d("M12 3.8 3.5 8.4 12 13l8.5-4.6Z", true), d("M3.5 12.4 12 17l8.5-4.6M3.5 16.2 12 20.8l8.5-4.6")],
  "lock-closed": [rect(5, 10.4, 14, 10.2, 2.4, true), d("M8 10.4V7.8a4 4 0 0 1 8 0v2.6"), dot(12, 15.5, 1.3)],
  "log-in": [d("M14 4h3.4a2.1 2.1 0 0 1 2.1 2.1v11.8a2.1 2.1 0 0 1-2.1 2.1H14M4 12h10.4M10.6 8.2 14.4 12l-3.8 3.8")],
  "logo-slack": [d("M9.6 4 8 20M16 4l-1.6 16M4.6 9.2h15.6M3.8 14.8h15.6")],
  mail: [rect(3.5, 5.5, 17, 13, 2.4, true), d("M4.4 7.4 12 12.8l7.6-5.4")],
  moon: [d("M19.6 14.6A8 8 0 0 1 9.4 4.4a8 8 0 1 0 10.2 10.2Z", true)],
  "musical-notes": [d("M9 17.4V6.2l10-2.2v11.4"), circle(6.8, 17.4, 2.3, true), circle(16.7, 15.4, 2.3, true)],
  people: [circle(9, 8.4, 3.3, true), d("M3.4 19.6a5.6 5.6 0 0 1 11.2 0"), circle(16.6, 9.4, 2.6, true), d("M15.6 14.3a4.6 4.6 0 0 1 5 5.1")],
  "person-add": [circle(10, 8.4, 3.6, true), d("M3.4 20a6.6 6.6 0 0 1 13.2 0M18.6 7.8v6M15.6 10.8h6")],
  "person-circle": [CIRCLE, circle(12, 10, 3), d("M6.6 18.1a6.4 6.4 0 0 1 10.8 0")],
  "phone-portrait": [PHONE, d("M11 18h2")],
  pin: [d("M9 3.6h6M10 3.6v5L7 12.2h10l-3-3.6v-5", true), d("M12 12.2v8.4")],
  pulse: [d("M3 12.4h3.9l2.3-5.2 3.7 10.2 2.4-5h5.7")],
  "qr-code": [rect(4, 4, 6.2, 6.2, 1.4, true), rect(13.8, 4, 6.2, 6.2, 1.4, true), rect(4, 13.8, 6.2, 6.2, 1.4, true), dot(15, 15, 1.2), dot(19, 15, 1.2), dot(17, 17, 1.2), dot(15, 19, 1.2), dot(19, 19, 1.2)],
  refresh: [d("M19.4 12a7.4 7.4 0 1 1-2.2-5.25M19.4 4.6v4h-4")],
  search: [circle(10.6, 10.6, 6.1), d("M15.2 15.2l5 5")],
  settings: [d(gear(12, 12, 9, 6.9, 8), true), circle(12, 12, 2.8)],
  share: [d("M12 14.6V3.8M8 7.6l4-4 4 4M8 10.4H6.6a2.1 2.1 0 0 0-2.1 2.1v6a2.1 2.1 0 0 0 2.1 2.1h10.8a2.1 2.1 0 0 0 2.1-2.1v-6a2.1 2.1 0 0 0-2.1-2.1H16")],
  "shield-checkmark": [d("M12 3.2 19 6v5.6c0 4.4-3 7.8-7 9.2-4-1.4-7-4.8-7-9.2V6Z", true), d("M8.8 12l2.3 2.3 4.2-4.5")],
  sparkles: [d(star(10, 13.4, 7.2, 2, 4), true), d(star(18, 6, 3.4, 1, 4), true)],
  square: [rect(4.5, 4.5, 15, 15, 2.8, true)],
  star: [d(star(12, 12.6, 9, 4.1, 5), true)],
  "stats-chart": [d("M5 20v-7.5M10 20V5M15 20v-9M20 20v-4.8")],
  terminal: [rect(3, 4.5, 18, 15, 2.4, true), d("M7 9.5l3 2.5-3 2.5M12.6 15h4.4")],
  time: [CIRCLE, d("M12 7.4V12l3.1 2")],
  videocam: [rect(3, 6.5, 12.6, 11, 2.4, true), d("M15.6 10.4 21 7.6v8.8l-5.4-2.8")],
} as const satisfies Record<string, readonly IconPart[]>;

type Glyph = keyof typeof GLYPHS;

export type IconName = Glyph | `${Glyph}-outline`;

/** The parts to draw for `name`, and whether its closed shapes are tinted. */
export function iconParts(name: IconName): { parts: readonly IconPart[]; solid: boolean } {
  const outline = name.endsWith("-outline");
  const glyph = (outline ? name.slice(0, -"-outline".length) : name) as Glyph;
  return { parts: GLYPHS[glyph], solid: !outline };
}

export const ICON_NAMES = Object.keys(GLYPHS) as Glyph[];
