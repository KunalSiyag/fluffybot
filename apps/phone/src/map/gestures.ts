import type { Bounds, Point } from "./simulation";

export const EDGE_STRIP_WIDTH = 18;
export const CLOSE_EDGE_WIDTH = 44;
export const MIN_SCALE = 0.3;
export const MAX_SCALE = 3;

export interface ViewTransform {
  x: number;
  y: number;
  scale: number;
}

export function gestureStart(gesture: { moveX: number; moveY: number; dx: number; dy: number }): Point {
  return { x: gesture.moveX - gesture.dx, y: gesture.moveY - gesture.dy };
}

export function opensFromEdge(dx: number, dy: number): boolean {
  return dx > 6 && dx > Math.abs(dy);
}

export function opensFromAnywhere(dx: number, dy: number): boolean {
  return dx > 16 && dx > Math.abs(dy) * 2.2;
}

export function closesFrom(start: Point, dx: number, dy: number, width: number, headerBottom: number): boolean {
  const fromEdge = start.x > width - CLOSE_EDGE_WIDTH;
  const fromHeader = start.y < headerBottom;
  return (fromEdge || fromHeader) && dx < -10 && -dx > Math.abs(dy) * 1.5;
}

export function settlesOpen(dx: number, vx: number, width: number): boolean {
  if (vx > 0.35) return true;
  if (vx < -0.35) return false;
  return dx > width * 0.4;
}

export function settlesClosed(dx: number, vx: number, width: number): boolean {
  if (vx < -0.35) return true;
  if (vx > 0.35) return false;
  return -dx > width * 0.4;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function centroid(touches: ReadonlyArray<{ pageX: number; pageY: number }>): Point {
  if (touches.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const touch of touches) {
    x += touch.pageX;
    y += touch.pageY;
  }
  return { x: x / touches.length, y: y / touches.length };
}

export function spread(touches: ReadonlyArray<{ pageX: number; pageY: number }>): number {
  const [a, b] = touches;
  return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
}

export function pinchTo(start: ViewTransform, startFocal: Point, focal: Point, startDistance: number, distance: number): ViewTransform {
  const ratio = startDistance > 0 && distance > 0 ? distance / startDistance : 1;
  const scale = clamp(start.scale * ratio, MIN_SCALE, MAX_SCALE);
  const worldX = (startFocal.x - start.x) / start.scale;
  const worldY = (startFocal.y - start.y) / start.scale;
  return { scale, x: focal.x - worldX * scale, y: focal.y - worldY * scale };
}

export function fitBounds(bounds: Bounds, viewport: { width: number; top: number; bottom: number }, maxScale = 1.6): ViewTransform {
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  const room = Math.max(1, viewport.bottom - viewport.top);
  const scale = clamp(Math.min(viewport.width / width, room / height, maxScale), MIN_SCALE, MAX_SCALE);
  return {
    scale,
    x: (viewport.width - width * scale) / 2 - bounds.minX * scale,
    y: viewport.top + (room - height * scale) / 2 - bounds.minY * scale,
  };
}

export function tween(from: ViewTransform, to: ViewTransform, progress: number): ViewTransform {
  const t = 1 - Math.pow(1 - clamp(progress, 0, 1), 3);
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, scale: from.scale + (to.scale - from.scale) * t };
}

export function toWorld(view: ViewTransform, screen: Point): Point {
  return { x: (screen.x - view.x) / view.scale, y: (screen.y - view.y) / view.scale };
}

export function labelOpacity(scale: number): number {
  return clamp((scale - 0.55) / 0.35, 0, 1);
}

export function arrowsShown(scale: number): boolean {
  return scale >= 1.15;
}

export function edgeEnd(from: Point, to: Point, inset: number): Point {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const length = Math.hypot(x, y);
  if (length <= inset) return { ...to };
  return { x: to.x - (x / length) * inset, y: to.y - (y / length) * inset };
}

export function arrowHead(at: Point, angle: number, size: number): string {
  const back = (side: number) => ({
    x: at.x - Math.cos(angle + side * 0.5) * size,
    y: at.y - Math.sin(angle + side * 0.5) * size,
  });
  const left = back(1);
  const right = back(-1);
  const r = (value: number) => Math.round(value * 10) / 10;
  return `M${r(left.x)} ${r(left.y)} L${r(at.x)} ${r(at.y)} L${r(right.x)} ${r(right.y)}`;
}
