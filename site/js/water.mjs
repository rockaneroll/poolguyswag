/**
 * The water itself, independent of what it stands in: a small height field
 * for rings, a spring surface per column for the waterline, and the loose
 * characters a splash throws. How it looks is in light.mjs.
 */

/** A cell is twice as tall as wide, so rings need a slower vertical to stay round. */
const SPREAD_X = 0.24;
const SPREAD_Y = 0.06;
const FADE = 0.972;
const PULL = 0.016;
const SURFACE_SPREAD = 0.2;
const SURFACE_FADE = 0.97;
const GRAVITY = 0.05;
const MAX_DROPS = 360;
/** Steps after the last touch at which the field is flat enough to skip. */
const REST = 260;

/** Deterministic noise in 0..1, so the still frame is always the same picture. */
export function hash(x, y = 0) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Light on the pool floor: two warped sine fields, bright where they cross
 * zero. Brightness gathers in thin lines, as it does under real ripples.
 * @returns {number} 0..1
 */
export function caustic(x, y, t) {
  const a = Math.sin(x * 0.23 + Math.sin(y * 0.19 + t * 0.7) * 1.5 + t * 0.5);
  const b = Math.sin(y * 0.33 - t * 0.35 + Math.sin(x * 0.13 - t * 0.55) * 1.8);
  const c = Math.sin((x + y) * 0.11 + t * 0.3);
  const v = 1 - Math.abs(a + b + c * 0.6) / 2.6;
  return v * v * v;
}

export class Water {
  /**
   * @param {number} cols
   * @param {number} rows Cells, not tiles.
   * @param {number[]} walls Columns that ripples bounce off.
   */
  constructor(cols, rows, walls = []) {
    this.cols = cols;
    this.rows = rows;
    this.now = new Float32Array(cols * rows);
    this.before = new Float32Array(cols * rows);
    this.next = new Float32Array(cols * rows);
    this.lift = new Float32Array(cols);
    this.speed = new Float32Array(cols);
    this.wall = new Uint8Array(cols);
    this.awake = 0;
    for (const x of walls) if (x >= 0 && x < cols) this.wall[x] = 1;
    /** @type {{ x: number, y: number, vx: number, vy: number, size: number }[]} In tiles. */
    this.drops = [];
  }

  /** Presses on the field at a cell. */
  poke(x, y, force, radius = 2) {
    this.awake = REST;
    for (let j = -radius; j <= radius; j += 1) {
      for (let i = -radius; i <= radius; i += 1) {
        const cx = Math.round(x) + i;
        const cy = Math.round(y) + j;
        if (cx < 0 || cy < 0 || cx >= this.cols || cy >= this.rows || this.wall[cx]) continue;
        const near = 1 - Math.hypot(i, j * 2) / (radius * 2 + 1);
        if (near > 0) this.now[cy * this.cols + cx] += force * near;
      }
    }
  }

  /** Pushes the waterline; positive goes down. */
  push(x, force, radius = 3) {
    for (let i = -radius; i <= radius; i += 1) {
      const cx = Math.round(x) + i;
      if (cx >= 0 && cx < this.cols && !this.wall[cx]) this.speed[cx] += force * (1 - Math.abs(i) / (radius + 1));
    }
  }

  /**
   * Throws characters up from a point on the surface (tiles).
   * @param {number} amount 1 is a small splash, 3 a sheet of spray.
   * @param {number} [drift] Sideways speed the whole splash inherits.
   */
  splash(x, y, amount, drift = 0) {
    const count = Math.min(MAX_DROPS - this.drops.length, Math.round(amount * 9));
    for (let i = 0; i < count; i += 1) {
      const side = Math.random() - 0.5;
      const up = Math.random();
      this.drops.push({
        x: x + side * 4,
        y: y - 1 - Math.random() * 2,
        // The higher a drop flies, the closer it stays to the middle.
        vx: side * (1.5 - up) * (0.5 + amount * 0.24) + drift * (0.4 + up * 0.6),
        vy: -(0.3 + up * 0.85) * Math.min(2.3, 0.7 + amount * 0.62),
        size: Math.random() * Math.min(1, 0.4 + amount * 0.3),
      });
    }
  }

  /** One fixed step of everything that moves. */
  step() {
    if (this.awake > 0) this.rings();
    const { cols, wall, lift, speed } = this;
    for (let x = 0; x < cols; x += 1) {
      if (wall[x]) continue;
      const here = lift[x];
      const left = x > 0 && !wall[x - 1] ? lift[x - 1] : here;
      const right = x < cols - 1 && !wall[x + 1] ? lift[x + 1] : here;
      speed[x] = (speed[x] + SURFACE_SPREAD * (left + right - here * 2) - PULL * here) * SURFACE_FADE;
    }
    for (let x = 0; x < cols; x += 1) lift[x] = Math.max(-7, Math.min(7, lift[x] + speed[x]));
  }

  rings() {
    const { cols, rows, now, before, next, wall } = this;
    this.awake -= 1;
    for (let y = 0; y < rows; y += 1) {
      const row = y * cols;
      for (let x = 0; x < cols; x += 1) {
        const at = row + x;
        if (wall[x]) continue;
        const here = now[at];
        // A wall or an edge mirrors the cell itself, which reflects the wave.
        const left = x > 0 && !wall[x - 1] ? now[at - 1] : here;
        const right = x < cols - 1 && !wall[x + 1] ? now[at + 1] : here;
        const up = y > 0 ? now[at - cols] : here;
        const down = y < rows - 1 ? now[at + cols] : here;
        next[at] = (here * 2 - before[at] + SPREAD_X * (left + right - here * 2) + SPREAD_Y * (up + down - here * 2)) * FADE;
      }
    }
    this.before = now;
    this.now = next;
    this.next = before;
    if (this.awake === 0) {
      this.now.fill(0);
      this.before.fill(0);
    }
  }

  /**
   * Moves the drops; `surfaceAt` tells where each one lands.
   * @param {(x: number) => number} surfaceAt Tile row of the waterline.
   */
  stepDrops(surfaceAt) {
    if (this.drops.length === 0) return;
    this.drops = this.drops.filter((drop) => {
      drop.vy += GRAVITY;
      drop.x += drop.vx;
      drop.y += drop.vy;
      if (drop.x < 0 || drop.x >= this.cols) return false;
      const line = surfaceAt(drop.x);
      if (drop.vy > 0 && drop.y >= line) {
        this.push(drop.x, 0.12 + drop.size * 0.2, 1);
        if (drop.size > 0.35) this.poke(drop.x, line / 2 + 2, 0.4 + drop.size * 0.7, 1);
        return false;
      }
      return true;
    });
  }

  /** Sideways slope of the field at a cell: this is what bends light. */
  slope(x, y) {
    const { cols, now } = this;
    const at = y * cols + x;
    const left = x > 0 ? now[at - 1] : now[at];
    const right = x < cols - 1 ? now[at + 1] : now[at];
    return right - left;
  }
}
