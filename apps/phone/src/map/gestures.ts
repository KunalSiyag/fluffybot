interface Point {
  x: number;
  y: number;
}

export const EDGE_STRIP_WIDTH = 18;
export const CLOSE_EDGE_WIDTH = 44;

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
