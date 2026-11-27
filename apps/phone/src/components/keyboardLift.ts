export const KEYBOARD_GAP = 10;
export const FALLBACK_KEYBOARD_MS = 250;

export function keyboardOverlap(frameBottom: number, keyboardTop: number): number {
  return Math.max(0, frameBottom - keyboardTop);
}

export function dockLift(overlap: number, dockBottom: number, gap = KEYBOARD_GAP): number {
  return overlap > 0 ? Math.max(0, overlap - dockBottom + gap) : 0;
}

export function keyboardDuration(duration: number | undefined): number {
  return duration && duration > 0 ? duration : FALLBACK_KEYBOARD_MS;
}
