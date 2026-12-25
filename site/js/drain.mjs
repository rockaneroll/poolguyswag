/**
 * Closing picture: the main drain at the bottom of the pool. The float that
 * came down the wall ends here and circles it; the whirl quickens a little as
 * the end of the page comes near.
 */

import { CellGrid, GLYPH } from './cells.mjs';
import { dock, floatTile } from './float.mjs';
import { refresh, run } from './motion.mjs';
import { hash } from './water.mjs';

const INK = { floor: 0, dim: 1, mid: 2, light: 3, grate: 4, hole: 5, float: 6, band: 7, rim: 8 };
const RAMP = [' ', ' ', '.', ':', '-', '=', '+', '*', 'd2', 'd4'].map((name) => GLYPH[name]);
const TURN = Math.PI * 2;
/** Way of the float around the grate, in radii of the grate. */
const ORBIT = 1.2;
/** Pixels before the end of the page over which the whirl speeds up, and by how much. */
const NEAR = 700;
const QUICKER = 1.1;

class Drain {
  constructor(canvas, words, cellWidth) {
    this.words = words;
    this.grid = new CellGrid(canvas, [
      '#01071C', '#0B2A78', '#1C4BC4', '#5E8BFF', '#1C4BC4', '#000000', '#FFE04A', '#FFFFFF', '#FFFFFF',
    ], cellWidth);
    this.time = 11;
    this.angle = 0.22 * 11 - 2.2;
    this.pace = 1;
    /** 1 at the end of the page. */
    this.near = 0;
    /** The float is drawn here unless the one on the wall is still under way. */
    this.holds = true;
  }

  fit() {
    if (!this.grid.fit()) return false;
    const { cols, rows } = this.grid;
    const phone = this.grid.canvas.clientWidth < 720;
    const stacked = this.grid.canvas.clientWidth < 1024;
    this.rings = phone ? 3 : 4;
    // Grate, way and float together stay inside the picture at every size.
    this.r = phone ? cols * 0.355 : stacked ? cols * 0.28 : Math.min(cols * 0.22, rows * 0.72);
    this.float = Math.max(5, this.r * 0.14);
    const reach = this.r * ORBIT + this.float + 1;
    this.cx = phone ? cols * 0.5 : stacked ? cols * 0.58 : cols * 0.67;
    this.cy = stacked ? rows * 2 - reach - 1 : rows;
    // Behind the words the current stays faint, or it would eat them.
    const words = this.words.getBoundingClientRect();
    const box = this.grid.canvas.getBoundingClientRect();
    this.quiet = { x: (words.right - box.left) / this.grid.tile, y: (words.bottom - box.top) / this.grid.tile + 2 };
    return true;
  }

  step() {
    const goal = 1 + QUICKER * this.near;
    this.pace += (goal - this.pace) * 0.04;
    this.time += this.pace / 60;
    this.angle += (this.pace * 0.22) / 60;
  }

  /** Middle of the float now, in tiles. */
  spot() {
    const { angle, r } = this;
    return { x: this.cx + Math.cos(angle) * r * ORBIT, y: this.cy + Math.sin(angle) * r * ORBIT };
  }

  /** The same in the window, for the float that wants to come here. */
  berth() {
    if (!this.grid.cols) return null;
    const box = this.grid.canvas.getBoundingClientRect();
    const { x, y } = this.spot();
    const { tile } = this.grid;
    return { x: box.left + (x + 0.5) * tile, y: box.top + (y + 0.5) * tile, r: this.float * tile };
  }

  draw() {
    const { grid, cx, cy, r } = this;
    // Read once for each picture, never while the page scrolls.
    const left = grid.canvas.getBoundingClientRect().bottom - window.innerHeight;
    this.near = Math.max(0, Math.min(1, 1 - left / NEAR));
    for (let y = 0; y < grid.rows; y += 1) {
      for (let x = 0; x < grid.cols; x += 1) this.water(x, y);
    }
    const reach = Math.ceil(r);
    for (let j = -reach; j <= reach; j += 1) {
      for (let i = -reach; i <= reach; i += 1) {
        const ink = this.plate(i, j);
        if (ink >= 0) grid.tileAt(Math.round(cx + i), Math.round(cy + j), ink);
      }
    }
    if (this.holds) this.buoy(this.spot(), this.float);
    grid.paint();
  }

  water(x, y) {
    const dx = x + 0.5 - this.cx;
    const dy = y * 2 + 1 - this.cy;
    const far = Math.hypot(dx, dy) / this.r;
    const arm = Math.sin(Math.atan2(dy, dx) * 3 + Math.log(far + 0.01) * 7 + this.time * 0.9) * 0.5 + 0.5;
    const near = Math.max(0, 1.35 - far * 0.42);
    const beside = Math.max(x - this.quiet.x, y * 2 - this.quiet.y) / 26;
    const hush = 0.36 + 0.64 * Math.min(1, Math.max(0, beside));
    const light = Math.min(0.99, arm ** 3 * near * 0.95 + (hash(x, y) - 0.5) * 0.12) * hush;
    const step = Math.max(0, Math.floor(light * RAMP.length));
    const ink = light > 0.62 ? INK.light : light > 0.3 ? INK.mid : INK.dim;
    this.grid.put(x, y, RAMP[step], ink, INK.floor);
  }

  /** Grate cover: a heavy rim and rings of slots, alternate rings offset. */
  plate(i, j) {
    const far = Math.hypot(i, j) / this.r;
    if (far > 1) return -1;
    if (far > 0.9) return INK.rim;
    if (far > 0.86) return INK.hole;
    const ring = Math.floor((far / 0.86) * this.rings);
    const inRing = (far / 0.86) * this.rings - ring;
    if (ring === 0) return far < 0.07 ? INK.hole : INK.rim;
    if (inRing < 0.34) return INK.rim;
    const count = ring * 6;
    const turn = ((Math.atan2(j, i) / TURN + 1) * count + (ring & 1) * 0.5) % 1;
    // Distance to the middle of the nearest bar: bars keep one width in every ring.
    return (Math.abs(turn - 0.5) * TURN * far * this.r) / count < 1.6 ? INK.rim : INK.hole;
  }

  buoy({ x, y }, r) {
    const reach = Math.ceil(r);
    for (let j = -reach; j <= reach; j += 1) {
      for (let i = -reach; i <= reach; i += 1) {
        const part = floatTile(i, j, r);
        if (part) this.grid.tileAt(Math.round(x) + i, Math.round(y) + j, part === 'band' ? INK.band : INK.float);
      }
    }
  }
}

export function initDrain(cellWidth) {
  const canvas = document.getElementById('drain');
  const words = document.querySelector('.last');
  if (!canvas || !words) return;
  const scene = new Drain(canvas, words, cellWidth);
  run(canvas, scene);
  dock({
    spot: () => scene.berth(),
    hold: (on) => {
      scene.holds = on;
      refresh(scene);
    },
  });
}
