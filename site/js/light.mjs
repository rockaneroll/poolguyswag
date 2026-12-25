/**
 * Light in the water. Sunlight through a moving surface gathers in a net:
 * round patches of calm blue with bright borders between them, wide where
 * three patches meet. It is computed as exactly that, the distance to the
 * border of a cell pattern whose centres wander slowly, with the corners
 * melted together. So it stays one connected web of curves while it drifts.
 */

import { hash } from './water.mjs';

/** Tiles per second the whole net moves by. */
const DRIFT_X = 1.5;
const DRIFT_Y = 0.35;
/** Ripples lie down: patches are this much wider than tall. */
const FLATTEN = 1.45;
/**
 * The distance is smooth, so it is worked out on every second tile and read
 * in between: a quarter of the work for the same curves.
 */
const STRIDE = 2;

export class Light {
  /** @param {number} cols @param {number} rows Cells. @param {number} size Patch size in tiles. */
  constructor(cols, rows, size) {
    this.size = size;
    /** How far the corners between three patches fill up, in tiles. */
    this.melt = size * 0.42;
    /** Half the width of a thread. */
    this.broad = 0.6 + size * 0.11;
    this.across = Math.ceil(cols / STRIDE) + 2;
    this.down = Math.ceil((rows * 2) / STRIDE) + 2;
    this.near = new Float32Array(this.across * this.down);
    this.wide = Math.ceil((cols + 16) / size) + 5;
    this.tall = Math.ceil(((rows * 2 + 16) * FLATTEN) / size) + 5;
    this.px = new Float32Array(this.wide * this.tall);
    this.py = new Float32Array(this.wide * this.tall);
  }

  /** Works the net out for a time, from a tile row down. */
  frame(time, from = 0) {
    const { size, wide, tall, px, py } = this;
    const ox = time * DRIFT_X;
    const oy = time * DRIFT_Y;
    const gx = Math.floor((ox - 8) / size) - 1;
    const gy = Math.floor((oy - 8) / size) - 1;
    for (let j = 0; j < tall; j += 1) {
      for (let i = 0; i < wide; i += 1) {
        const a = hash(gx + i, gy + j);
        const b = hash(gy + j + 51, gx + i + 17);
        px[j * wide + i] = (gx + i + 0.5 + 0.4 * Math.sin(time * (0.25 + a * 0.3) + b * 6.3)) * size;
        py[j * wide + i] = (gy + j + 0.5 + 0.4 * Math.cos(time * (0.22 + b * 0.3) + a * 6.3)) * size;
      }
    }
    for (let j = Math.max(0, Math.floor(from / STRIDE)); j < this.down; j += 1) this.line(j, time, ox, oy, gx, gy);
  }

  /** One row of the coarse grid. */
  line(j, time, ox, oy, gx, gy) {
    const { size, melt, wide, across, px, py, near } = this;
    const y = j * STRIDE;
    // A slow bend on top: borders are ruler-straight, light is not.
    const bendX = 3.4 * Math.sin(y * 0.13 + time * 0.3);
    const bendY = 2.4 * Math.sin(y * 0.11 + time * 0.17);
    for (let i = 0; i < across; i += 1) {
      const x = i * STRIDE;
      const X = x + ox + bendX + 2.4 * Math.sin(x * 0.07 + y * 0.05);
      const Y = y * FLATTEN + oy + bendY + 3.4 * Math.sin(x * 0.09 - time * 0.2);
      const ci = Math.floor(X / size) - gx;
      const cj = Math.floor(Y / size) - gy;
      let first = 1e9;
      let second = 1e9;
      let third = 1e9;
      for (let v = cj - 1; v <= cj + 1; v += 1) {
        for (let u = ci - 1; u <= ci + 1; u += 1) {
          const dx = px[v * wide + u] - X;
          const dy = py[v * wide + u] - Y;
          const d = dx * dx + dy * dy;
          if (d < first) { third = second; second = first; first = d; } else if (d < second) { third = second; second = d; } else if (d < third) third = d;
        }
      }
      const b = Math.sqrt(second);
      const gap = Math.max(0, melt - Math.sqrt(third) + b);
      near[j * across + i] = (b - (gap * gap) / (melt * 4) - Math.sqrt(first)) / 2;
    }
  }

  /** Distance in tiles from a spot to the nearest border; below 0 in a corner. */
  far(x, y) {
    const { across, down, near } = this;
    const u = Math.max(0, Math.min(across - 1.001, x / STRIDE));
    const v = Math.max(0, Math.min(down - 1.001, y / STRIDE));
    const i = u | 0;
    const j = v | 0;
    const s = u - i;
    const t = v - j;
    const at = j * across + i;
    return (near[at] * (1 - s) + near[at + 1] * s) * (1 - t) + (near[at + across] * (1 - s) + near[at + across + 1] * s) * t;
  }
}
