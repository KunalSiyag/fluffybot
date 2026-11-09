import { memo } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { MASCOT } from "../mascot-data.generated";
import { colors } from "../theme";
import type { Bot, Session } from "../types";
import { attachmentUrl, authHeaders } from "../api";

type BodyId = keyof typeof MASCOT.bodies;
type ColorId = keyof typeof MASCOT.colors;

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

function gradientFor(color: string): readonly string[] {
  if (color === "chrome") return MASCOT.chromeGradient;
  const fill = MASCOT.colors[color as ColorId] ?? MASCOT.colors.green;
  return [mix(fill, "#ffffff", 0.55), fill, mix(fill, "#000000", 0.42)];
}

function anchorTransform(anchor: { x: number; y: number; scale: number }): string {
  const [cx, cy] = MASCOT.faceCentre;
  return `translate(${anchor.x} ${anchor.y}) scale(${anchor.scale}) translate(${-cx} ${-cy})`;
}

const xmlCache = new Map<string, string>();

function mascotXml(color: string, bodyId: string | null | undefined, faceColor: string | null | undefined): string {
  const key = `${color}|${bodyId ?? ""}|${faceColor ?? ""}`;
  const cached = xmlCache.get(key);
  if (cached) return cached;
  const body = MASCOT.bodies[(bodyId ?? MASCOT.defaultBody) as BodyId] ?? MASCOT.bodies[MASCOT.defaultBody as BodyId];
  const [light, mid, edge] = gradientFor(color);
  const ink = faceColor === "black" ? "#000000" : faceColor === "white" ? "#ffffff" : color === "chrome" ? MASCOT.chromeEyes : "#ffffff";
  const span = MASCOT.viewSpan;
  const xml =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-15 -15 ${span} ${span}">` +
    `<defs><linearGradient id="g" x1="1" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${light}"/><stop offset="55%" stop-color="${mid}"/><stop offset="100%" stop-color="${edge}"/>` +
    `</linearGradient></defs>` +
    `<g transform="${body.fit}">${body.body.replace(/\{\{GRADIENT\}\}/g, "url(#g)")}</g>` +
    `<g transform="${anchorTransform(body.anchor)}">${MASCOT.eyes.map((d) => `<path d="${d}" fill="${ink}"/>`).join("")}</g>` +
    `</svg>`;
  xmlCache.set(key, xml);
  return xml;
}

export const Mascot = memo(function Mascot({
  color,
  body,
  faceColor,
  size,
}: {
  color: string;
  body?: string | null;
  faceColor?: string | null;
  size: number;
}) {
  return <SvgXml xml={mascotXml(color, body, faceColor)} width={size} height={size} />;
});

export const BotAvatar = memo(function BotAvatar({
  bot,
  session,
  size = 52,
}: {
  bot: Pick<Bot, "name" | "color" | "mascotBody" | "mascotFaceColor" | "avatarUrl"> & { avatarCrop?: string };
  session: Session | null;
  size?: number;
}) {
  if (bot.avatarUrl && session && bot.avatarCrop !== "mascot") {
    return (
      <Image
        source={{ uri: attachmentUrl(session, bot.avatarUrl), headers: authHeaders(session) }}
        style={{ width: size, height: size, borderRadius: bot.avatarCrop === "square" ? size * 0.18 : bot.avatarCrop === "rounded" ? size * 0.3 : size / 2 }}
      />
    );
  }
  return <Mascot color={bot.color ?? "green"} body={bot.mascotBody} faceColor={bot.mascotFaceColor} size={size} />;
});

export function InitialAvatar({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <View style={[avatarStyles.initial, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={[avatarStyles.initialText, { fontSize: size * 0.4 }]}>{name.trim().charAt(0).toUpperCase() || "D"}</Text>
    </View>
  );
}

const avatarStyles = StyleSheet.create({
  initial: { backgroundColor: colors.raised, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#ffffff14" },
  initialText: { color: colors.secondary, fontWeight: "500" },
});
