/** The looks a bot's mascot can wear, by the `mascotBody` id a bot stores. */

import { z } from "zod";

import { FLUFFY_LOOKS } from "./fluffy.ts";

/** Every selectable look, in the order the picker shows them. */
export const MASCOT_BODY_IDS = ["cursor", "blob", "circle", "squircle", "capsule", "drop", "shield", "hexagon", "diamond", "star"] as const;

export type MascotBodyId = (typeof MASCOT_BODY_IDS)[number];

export const mascotBodySchema = z.enum(MASCOT_BODY_IDS);

export interface MascotBody {
  id: MascotBodyId;
  /** The name the picker shows and reads aloud. */
  name: string;
}

/** A new bot's look, and the fallback for any unrecognised value. */
export const DEFAULT_MASCOT_BODY: MascotBodyId = "cursor";

const look = (id: MascotBodyId): MascotBody => ({ id, name: FLUFFY_LOOKS[id].name });

export const MASCOT_BODIES: Record<MascotBodyId, MascotBody> = {
  cursor: look("cursor"),
  blob: look("blob"),
  circle: look("circle"),
  squircle: look("squircle"),
  capsule: look("capsule"),
  drop: look("drop"),
  shield: look("shield"),
  hexagon: look("hexagon"),
  diamond: look("diamond"),
  star: look("star"),
};

/** Runtime-safe read of an untrusted persisted or streamed body id. */
export function botMascotBody(value: unknown): MascotBodyId {
  return mascotBodySchema.safeParse(value).data ?? DEFAULT_MASCOT_BODY;
}
