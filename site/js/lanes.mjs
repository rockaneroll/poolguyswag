/**
 * Swimming lanes with a level each. The first screen and the playground both
 * draw with this scene; they differ only in where the lanes sit and in who
 * sets the levels.
 */

import { CLEAR, paintFigure, stepOf } from './bathers.mjs';
import { CellGrid, GLYPH } from './cells.mjs';
import { crest, laySurface, rope } from './crest.mjs';
import { INK, palette } from './ink.mjs';
import { Light } from './light.mjs';
import { numeral, standingSize } from './numerals.mjs';
import { groundAt, shade } from './shade.mjs';
import { Water } from './water.mjs';
import { grate } from './whirl.mjs';

const EASE = 0.09;
const LAND_SPLASH = 2.2;
/** Seconds the first filling takes, all lanes from one tap. */
const FILL = 1.2;
/** Steps after which an opened drain pulls with its full reach. */
const OPEN = 30;
/** Side of a wall tile in a drained lane. */
const TILE = 8;

/** Flying characters, from spent to big and fast. */
const DROPS = ['.', ':', '*', 'o', '0'].map((char) => GLYPH[char]);

/**
 * @typedef {object} Lane
 * @property {number} level Share left, 0..1.
 * @property {boolean} [hot] This one expires: accent colour and an open drain.
 * @property {boolean} [off] Not in use: a drained lane without a numeral.
 * @property {boolean} [picked] The route ends here: its line is yellow.
 */

export class Lanes {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} options
   * @param {{ air: string, water: string, paint: string, dim: string, depths?: string[] }} options.colors
   * @param {(w: number) => number} options.cellWidth
   * @param {(box: { w: number, h: number }) => { top: number, floor: number, left?: number, right?: number, clear?: number, inset?: number }} options.measure
   *   CSS pixels inside the canvas: the 100% and the 0% line, the outer ropes,
   *   the line no figure may rise above, and the distance of a figure from the
   *   rope on its left (middle of the lane without it).
   */
  constructor(canvas, { colors, cellWidth, measure }) {
    this.grid = new CellGrid(canvas, palette(colors), cellWidth);
    this.measure = measure;
    /** @type {Lane[]} */
    this.lanes = [];
    this.shown = [];
    /** Tiles kept free at the right rope of every lane. */
    this.spare = 3;
    /** Steps since the drain of a lane opened; 0 is closed. */
    this.opened = [];
    /** Boxes in tiles, { x0, y0, x1, y1 }, that no drop may cross: text of the page. */
    this.quiet = [];
    this.time = 7.3;
    this.dive = null;
    /** Seconds since the pool began to fill, or null when it is full. */
    this.filled = null;
  }

  /** Empties the pool and lets it fill once. The figures wait on the floor. */
  pour() {
    this.filled = 0;
    this.shown = this.lanes.map(() => 0);
  }

  /** @param {Lane[]} lanes @param {boolean} [now] Skip the easing. */
  set(lanes, now = false) {
    this.lanes = lanes;
    if (now || this.shown.length !== lanes.length) this.shown = lanes.map((lane) => (lane.off ? 0 : lane.level));
    if (this.edges) this.makeNumerals();
  }

  fit() {
    const { grid } = this;
    if (!grid.fit()) return false;
    const { clientWidth: w, clientHeight: h } = grid.canvas;
    const box = this.measure({ w, h });
    const tiles = (px) => px / grid.tile;
    this.top = Math.round(tiles(box.top));
    this.floor = Math.round(tiles(box.floor));
    this.clear = Math.ceil(tiles(box.clear ?? 0));
    // Figures share their left edge with the text of the lane, to the nearest tile.
    this.starts = box.inset === undefined ? null : this.lanes.map((_, i) => Math.round(tiles((((box.right ?? w) - (box.left ?? 0)) * i) / this.lanes.length + (box.left ?? 0) + box.inset)));
    const left = Math.round(tiles(box.left ?? 0));
    const right = Math.min(grid.cols, Math.round(tiles(box.right ?? w)));
    const count = this.lanes.length;
    this.edges = Array.from({ length: count + 1 }, (_, i) => left + Math.round(((right - left) * i) / count));
    this.water = new Water(grid.cols, grid.rows, this.edges.slice(1, box.right ? undefined : -1));
    this.light = new Light(grid.cols, grid.rows, Math.max(12, Math.min(24, (this.edges[1] - left) * 0.42)));
    this.surface = new Float32Array(grid.cols);
    this.still = new Uint8Array(grid.cols);
    this.lane = Int8Array.from({ length: grid.cols }, (_, x) => this.edges.findLastIndex((edge) => x >= edge));
    this.lane.forEach((lane, x) => { if (lane >= count) this.lane[x] = -1; });
    this.makeNumerals();
    return true;
  }

  /** Tile row of a level, without any waves. */
  row(level) { return Math.round(this.floor - level * (this.floor - this.top)); }

  makeNumerals() {
    const size = this.sizeOf(this.edges[1] - this.edges[0] - 1);
    this.figures = this.lanes.map((lane) => (lane.off ? null : numeral(String(Math.round(lane.level * 100)), size)));
    this.size = size;
  }

  /**
   * One size for all lanes: the largest whose dry part stays under the text
   * above and whose reflection still fits the shallowest lane.
   */
  sizeOf(width) {
    const used = this.lanes.filter((lane) => !lane.off);
    const air = Math.min(...used.map((lane) => this.row(lane.level) - this.clear));
    const depth = Math.min(...used.map((lane) => this.floor - this.row(lane.level)));
    return standingSize(air, depth - 1, width - (width < 24 ? 5 : 8), 2);
  }

  /** Index of the lane at a column, or -1. */
  laneAt(x) { return x >= 0 && x < this.lane.length ? this.lane[x] : -1; }

  /** Drained: not in use, or nothing left. */
  isDry(i) { return this.lanes[i].off || this.shown[i] <= 0.002; }

  /** Where the figure of a lane stands right now, or null. In shallow water it stands on the floor. */
  pose(i) {
    const figure = this.figures[i];
    if (!figure || this.lanes[i].off) return null;
    const rest = this.row(this.shown[i]);
    const width = this.edges[i + 1] - this.edges[i];
    const step = stepOf(this.size.stem);
    // Where the text below begins, but clear of what lies at the right rope.
    const x = this.starts
      ? Math.max(this.edges[i] + 1, Math.min(this.starts[i], this.edges[i + 1] - this.spare - figure.w))
      : this.edges[i] + Math.floor((width + 1 - figure.w - step) / 2);
    // The line of the surface runs on in front: it closes an 8 that stands in it.
    return { x, y: Math.min(rest - this.size.dry, this.floor - figure.h), cut: rest + 1, step };
  }

  /** Columns a figure stands in: there the surface lies at its true level. */
  layStill() {
    this.still.fill(0);
    this.poses = this.lanes.map((_, i) => this.pose(i));
    this.poses.forEach((pose, i) => {
      if (!pose) return;
      const from = Math.max(this.edges[i], pose.x - CLEAR);
      this.still.fill(1, from, Math.min(this.edges[i + 1], pose.x + this.figures[i].w + pose.step + CLEAR));
    });
  }

  /** How far the surface wants to be from its level at a column, in tiles. */
  swell(x, lane) {
    const t = this.time;
    // One long swell and a second, slower one: a period of about five seconds.
    let y = Math.sin(x * 0.12 + t * 1.25 + lane * 2) * 0.9 + Math.sin(x * 0.07 - t * 0.8 + lane) * 0.6;
    if (this.lanes[lane].hot && this.opened[lane] > 0) {
      // The drain pulls the surface above it down.
      const d = (x - this.eyes[lane].x) / 7;
      y += (1.4 + Math.sin(t * 0.9) * 0.6) * Math.exp(-d * d);
    }
    return y + this.water.lift[Math.min(this.water.lift.length - 1, Math.floor(x))];
  }

  /** Pointer input in CSS pixels: a place and the way it came since the last event. */
  touch(px, py, dx, dy) {
    if (!this.water) return;
    const { tile, cols } = this.grid;
    const way = Math.hypot(dx, dy) / tile;
    // A fast hand skips many tiles between two events: fill the way in.
    const marks = Math.min(12, Math.max(1, Math.ceil(way / 3)));
    const speed = Math.min(9, way);
    for (let i = 1; i <= marks; i += 1) {
      const x = (px - dx * (1 - i / marks)) / tile;
      const y = (py - dy * (1 - i / marks)) / tile;
      if (x < 0 || x >= cols) continue;
      const line = this.surface[Math.floor(x)] || this.floor;
      if (y > line + 1) this.water.poke(x, y / 2, (0.3 + speed * 0.12) / Math.sqrt(marks), 2);
      if (Math.abs(y - line) > 4 + speed * 0.8 || this.laneAt(Math.floor(x)) < 0) continue;
      this.water.push(x, (Math.min(1.5, 0.2 + speed * 0.2) * (dy < 0 ? -1 : 1)) / Math.sqrt(marks), 3);
      if (speed > 1.8) this.water.splash(x, line, (speed * 0.42) / Math.sqrt(marks), Math.max(-1.1, Math.min(1.1, (dx / tile) * 0.09)));
    }
  }

  /** One fixed step (1/60 s). */
  step() {
    this.time += 1 / 60;
    if (this.filled !== null) this.fill();
    else this.lanes.forEach((lane, i) => {
      const move = this.glide(i, lane.off ? 0 : lane.level);
      this.shown[i] += move;
      if (Math.abs(move) > 0.002 && Math.random() < 0.5) {
        this.water.push(this.edges[i] + Math.random() * (this.edges[i + 1] - this.edges[i]), move * 14, 2);
      }
    });
    this.lanes.forEach((_, i) => { this.opened[i] = this.covers(i) ? Math.min(OPEN, (this.opened[i] ?? 0) + 1) : 0; });
    // Now and then a single drop jumps, or water at rest would look frozen.
    if (Math.random() < 0.004) {
      const x = Math.floor(Math.random() * this.grid.cols);
      if (this.lane[x] >= 0 && !this.isDry(this.lane[x]) && this.still[x] === 0) this.water.splash(x, this.surface[x], 0.4);
    }
    this.dive?.step(this);
    this.water.step();
    this.water.stepDrops((x) => this.surface[Math.floor(x)]);
  }

  /** How far a level moves in one step; a scene may give its water more weight. */
  glide(i, goal) { return (goal - this.shown[i]) * EASE; }

  /** The water rises everywhere at once; each lane stops at its own level. */
  fill() {
    this.filled += 1 / 60;
    const t = Math.min(1, this.filled / FILL);
    const height = Math.max(...this.lanes.map((lane) => (lane.off ? 0 : lane.level))) * t * (2 - t);
    this.lanes.forEach((lane, i) => {
      const goal = lane.off ? 0 : lane.level;
      if (this.shown[i] === goal) return;
      this.shown[i] = t === 1 ? goal : Math.min(goal, height);
      if (this.shown[i] < goal) return;
      // Arriving, it swings past once and throws a few drops.
      const x = this.edges[i + 1] - 6;
      this.water.push(x, -1.1, 5);
      this.water.splash(x, this.row(goal), 0.7);
    });
    if (t === 1) this.filled = null;
  }

  /** Jumps to the finished picture: used when nothing may move. */
  settle() {
    this.filled = null;
    this.shown = this.lanes.map((lane) => (lane.off ? 0 : lane.level));
    this.opened = this.lanes.map((_, i) => (this.covers(i) ? OPEN : 0));
    this.dive?.finish();
  }

  splashDown(x) {
    const line = this.surface[Math.floor(x)];
    this.water.push(x, 1.3, 4);
    this.water.splash(x, line, LAND_SPLASH);
    this.water.poke(x, (line + 5) / 2, 3, 3);
  }

  draw() {
    const { grid, edges, lanes, lane, surface } = this;
    grid.data.fill(0);
    this.eyes = lanes.map((_, i) => this.eye(i));
    this.layStill();
    this.light.frame(this.time, this.row(Math.max(...this.shown)) - 9);
    lanes.forEach((_, i) => laySurface(this, i));
    for (let x = 0; x < grid.cols; x += 1) {
      const at = lane[x];
      if (at === -1) {
        surface[x] = this.floor + 4;
        for (let y = this.floor >> 1; y < grid.rows; y += 1) grid.put(x, y, 0, INK.floor, INK.floor);
        continue;
      }
      for (let y = Math.max(0, surface[x] >> 1); y < grid.rows; y += 1) shade(this, x, y, at, surface[x]);
    }
    lanes.forEach((_, i) => {
      if (this.isDry(i)) this.basin(edges[i], edges[i + 1]);
      // The hole opens in two steps, small and full.
      const { x, y, radius } = this.eyes[i];
      if (this.opened[i] > 0) grate(grid, x, y, this.opened[i] < 5 ? radius / 2 : radius);
    });
    crest(this);
    for (let i = 1; i < edges.length; i += 1) rope(this, edges[i]);
    this.dive?.draw(this);
    for (const drop of this.water.drops) this.drop(drop);
    // Figures come last: nothing on this page may cover a number.
    this.poses.forEach((pose, i) => {
      if (pose) paintFigure(grid, this.figures[i], pose, { hot: lanes[i].hot === true, time: this.time, floor: this.floor });
    });
    grid.paint();
  }

  /** A drained lane keeps its place: bare wall tiles from the coping to the floor. */
  basin(from, to) {
    const { grid, top, floor } = this;
    for (let ty = top; ty < floor; ty += 1) {
      const joint = (floor - ty) % TILE === 0;
      for (let x = from; x < to; x += 1) {
        grid.tileAt(x, ty, ty === top ? INK.soft : joint || (x - from) % TILE === 0 ? INK.faint : INK.mid);
      }
    }
    for (let y = floor >> 1; y < grid.rows; y += 1) for (let x = from; x < to; x += 1) grid.put(x, y, 0, INK.floor, INK.floor);
  }

  /** 0 at a figure and up to two tiles around it, 1 in open water: light keeps away from a number. */
  hush(x, y, lane) {
    const pose = this.poses[lane];
    if (!pose) return 1;
    const figure = this.figures[lane];
    const dx = Math.max(pose.x - x, x - (pose.x + figure.w + pose.step - 1), 0);
    const dy = Math.max(pose.y - y, y - (pose.y + figure.h + 1), 0);
    const near = (Math.max(dx, dy) - CLEAR) / 4;
    return near <= 0 ? 0 : near >= 1 ? 1 : near * near * (3 - 2 * near);
  }

  /** The drain opens once the water has passed its upper rim. */
  covers(i) {
    const { hot, off } = this.lanes[i];
    if (!hot || off || !this.edges) return false;
    const { y, radius } = this.eye(i);
    return this.row(this.shown[i]) < y - radius - 1;
  }

  /** Middle and size of the open drain, in tiles, and how far it pulls now. */
  eye(lane) {
    const width = this.edges[lane + 1] - this.edges[lane];
    const radius = Math.max(2.5, Math.min(width * (width < 24 ? 0.22 : 0.17), (this.floor - this.top) * 0.16));
    return this.eyeAt(lane, this.edges[lane] + Math.floor(width * (this.starts === null ? 0.5 : 0.54)) + 0.5, radius);
  }

  eyeAt(lane, x, radius) {
    const width = this.edges[lane + 1] - this.edges[lane];
    const open = (this.opened[lane] ?? 0) / OPEN;
    return { x, y: this.floor - Math.ceil(radius) - 3, radius, reach: open > 0.2 ? radius + (width * 0.5 - radius) * open : 0 };
  }

  drop(drop) {
    const x = Math.floor(drop.x);
    const lane = this.laneAt(x);
    // Behind a figure it is hidden, its open counters included.
    const pose = this.poses[lane];
    if (pose && x >= pose.x - 2 && x < pose.x + this.figures[lane].w + 2 && drop.y >= pose.y - 2) return;
    if (this.quiet.some(({ x0, y0, x1, y1 }) => x >= x0 && x <= x1 && drop.y >= y0 && drop.y <= y1)) return;
    const size = Math.max(0, Math.min(DROPS.length - 1, Math.floor(drop.size * 3.2 + (drop.vy < 0 ? 1.6 : 0.6))));
    this.grid.put(x, Math.floor(drop.y / 2), DROPS[size], this.lanes[lane]?.hot ? INK.hot : INK.white, INK.air);
  }
}
