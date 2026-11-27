export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SimNodeInput {
  id: string;
  radius: number;
}

export interface SimLinkInput {
  source: string;
  target: string;
  weight: number;
}

export interface SimOptions {
  linkDistance: number;
  charge: number;
  gravity: number;
  velocityDecay: number;
  alphaDecay: number;
  alphaMin: number;
  distanceMax: number;
  collidePad: number;
}

export const DEFAULT_SIM: SimOptions = {
  linkDistance: 64,
  charge: 260,
  gravity: 0.045,
  velocityDecay: 0.42,
  alphaDecay: 1 - Math.pow(0.002, 1 / 300),
  alphaMin: 0.002,
  distanceMax: 420,
  collidePad: 10,
};

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SEED_RADIUS = 18;
const DRAG_HEAT = 0.3;

interface Link {
  a: number;
  b: number;
  strength: number;
  bias: number;
}

export class ForceSimulation {
  readonly ids: string[];
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly radius: Float64Array;
  alpha = 1;
  alphaTarget = 0;
  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  private readonly pinned: Uint8Array;
  private readonly links: Link[];
  private readonly index: Map<string, number>;
  private readonly options: SimOptions;

  constructor(nodes: SimNodeInput[], links: SimLinkInput[], previous?: ReadonlyMap<string, Point>, options: Partial<SimOptions> = {}) {
    this.options = { ...DEFAULT_SIM, ...options };
    const count = nodes.length;
    this.ids = nodes.map((node) => node.id);
    this.index = new Map(this.ids.map((id, at) => [id, at]));
    this.x = new Float64Array(count);
    this.y = new Float64Array(count);
    this.vx = new Float64Array(count);
    this.vy = new Float64Array(count);
    this.radius = Float64Array.from(nodes, (node) => node.radius);
    this.pinned = new Uint8Array(count);

    const degree = new Float64Array(count);
    const pairs: Array<{ a: number; b: number; weight: number }> = [];
    for (const link of links) {
      const a = this.index.get(link.source);
      const b = this.index.get(link.target);
      if (a === undefined || b === undefined || a === b) continue;
      pairs.push({ a, b, weight: link.weight });
      degree[a]! += 1;
      degree[b]! += 1;
    }
    this.links = pairs.map(({ a, b, weight }) => ({
      a,
      b,
      strength: weight / Math.min(degree[a]!, degree[b]!),
      bias: degree[a]! / (degree[a]! + degree[b]!),
    }));

    let known = 0;
    nodes.forEach((node, at) => {
      const was = previous?.get(node.id);
      if (!was) return;
      this.x[at] = was.x;
      this.y[at] = was.y;
      known += 1;
    });
    const placed = new Uint8Array(count);
    nodes.forEach((node, at) => {
      if (previous?.has(node.id)) placed[at] = 1;
    });
    for (let at = 0; at < count; at += 1) {
      if (placed[at]) continue;
      const anchor = this.links.find((link) => (link.a === at && placed[link.b]) || (link.b === at && placed[link.a]));
      const theta = at * GOLDEN_ANGLE;
      if (anchor) {
        const other = anchor.a === at ? anchor.b : anchor.a;
        this.x[at] = this.x[other]! + Math.cos(theta) * this.options.linkDistance * 0.6;
        this.y[at] = this.y[other]! + Math.sin(theta) * this.options.linkDistance * 0.6;
      } else {
        const r = SEED_RADIUS * Math.sqrt(0.5 + at);
        this.x[at] = Math.cos(theta) * r;
        this.y[at] = Math.sin(theta) * r;
      }
      placed[at] = 1;
    }
    if (known > 0) this.alpha = known === count ? 0.12 : 0.35;
  }

  get size(): number {
    return this.ids.length;
  }

  get asleep(): boolean {
    return this.alphaTarget === 0 && this.alpha < this.options.alphaMin;
  }

  indexOf(id: string): number | undefined {
    return this.index.get(id);
  }

  position(id: string): Point | undefined {
    const at = this.index.get(id);
    return at === undefined ? undefined : { x: this.x[at]!, y: this.y[at]! };
  }

  positions(): Map<string, Point> {
    return new Map(this.ids.map((id, at) => [id, { x: this.x[at]!, y: this.y[at]! }]));
  }

  isPinned(id: string): boolean {
    const at = this.index.get(id);
    return at !== undefined && this.pinned[at] === 1;
  }

  wake(alpha = 0.3) {
    this.alpha = Math.max(this.alpha, alpha);
  }

  pin(id: string, x: number, y: number) {
    const at = this.index.get(id);
    if (at === undefined) return;
    this.pinned[at] = 1;
    this.x[at] = x;
    this.y[at] = y;
    this.vx[at] = 0;
    this.vy[at] = 0;
    this.alphaTarget = DRAG_HEAT;
    this.wake(DRAG_HEAT);
  }

  release(id: string) {
    const at = this.index.get(id);
    if (at !== undefined) this.pinned[at] = 0;
    if (!this.pinned.includes(1)) this.alphaTarget = 0;
  }

  tick(): number {
    const { charge, distanceMax, gravity, linkDistance, velocityDecay, alphaDecay, collidePad } = this.options;
    const count = this.size;
    const { x, y, vx, vy, radius, pinned } = this;
    const alpha = this.alpha;

    for (const { a, b, strength, bias } of this.links) {
      let dx = x[b]! + vx[b]! - x[a]! - vx[a]!;
      let dy = y[b]! + vy[b]! - y[a]! - vy[a]!;
      const length = Math.hypot(dx, dy) || 1e-6;
      const pull = ((length - linkDistance) / length) * alpha * strength;
      dx *= pull;
      dy *= pull;
      vx[b]! -= dx * bias;
      vy[b]! -= dy * bias;
      vx[a]! += dx * (1 - bias);
      vy[a]! += dy * (1 - bias);
    }

    const cell = distanceMax;
    const buckets = new Map<string, number[]>();
    const cellOf = (at: number) => [Math.floor(x[at]! / cell), Math.floor(y[at]! / cell)] as const;
    for (let at = 0; at < count; at += 1) {
      const [cx, cy] = cellOf(at);
      const key = `${cx},${cy}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(at);
      else buckets.set(key, [at]);
    }
    const reach = distanceMax * distanceMax;
    for (let i = 0; i < count; i += 1) {
      const [cx, cy] = cellOf(i);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = buckets.get(`${cx + ox},${cy + oy}`);
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue;
            let dx = x[j]! - x[i]!;
            let dy = y[j]! - y[i]!;
            let squared = dx * dx + dy * dy;
            if (squared >= reach) continue;
            if (squared < 1e-6) {
              const theta = (i * 31 + j * 17) * GOLDEN_ANGLE;
              dx = Math.cos(theta) * 1e-3;
              dy = Math.sin(theta) * 1e-3;
              squared = 1e-6;
            }
            const push = (charge * alpha) / Math.max(squared, 1);
            vx[i]! -= dx * push;
            vy[i]! -= dy * push;
            vx[j]! += dx * push;
            vy[j]! += dy * push;
            const distance = Math.sqrt(squared);
            const least = radius[i]! + radius[j]! + collidePad;
            if (distance < least) {
              const overlap = ((least - distance) / distance) * 0.35;
              vx[i]! -= dx * overlap;
              vy[i]! -= dy * overlap;
              vx[j]! += dx * overlap;
              vy[j]! += dy * overlap;
            }
          }
        }
      }
    }

    let energy = 0;
    for (let at = 0; at < count; at += 1) {
      if (pinned[at]) {
        vx[at] = 0;
        vy[at] = 0;
        continue;
      }
      vx[at]! -= x[at]! * gravity * alpha;
      vy[at]! -= y[at]! * gravity * alpha;
      vx[at]! *= 1 - velocityDecay;
      vy[at]! *= 1 - velocityDecay;
      x[at]! += vx[at]!;
      y[at]! += vy[at]!;
      energy += vx[at]! * vx[at]! + vy[at]! * vy[at]!;
    }
    this.alpha += (this.alphaTarget - this.alpha) * alphaDecay;
    return energy;
  }

  settle(limit = 600): number {
    let steps = 0;
    while (!this.asleep && steps < limit) {
      this.tick();
      steps += 1;
    }
    return steps;
  }

  bounds(pad: number): Bounds {
    if (this.size === 0) return { minX: -pad, minY: -pad, maxX: pad, maxY: pad };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let at = 0; at < this.size; at += 1) {
      const r = this.radius[at]!;
      minX = Math.min(minX, this.x[at]! - r);
      minY = Math.min(minY, this.y[at]! - r);
      maxX = Math.max(maxX, this.x[at]! + r);
      maxY = Math.max(maxY, this.y[at]! + r);
    }
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }

  nearest(point: Point, slop: number): string | null {
    let best: string | null = null;
    let bestDistance = Infinity;
    for (let at = 0; at < this.size; at += 1) {
      const distance = Math.hypot(this.x[at]! - point.x, this.y[at]! - point.y);
      if (distance <= this.radius[at]! + slop && distance < bestDistance) {
        best = this.ids[at]!;
        bestDistance = distance;
      }
    }
    return best;
  }
}
