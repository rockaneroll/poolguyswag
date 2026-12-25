/**
 * The route on the playground stage: a dashed line that leaves the left deck,
 * runs above all lanes and ends in one solid arrow over the figure of the
 * pool the router chose. A pool with two windows gets a bracket over both
 * lanes, because one task draws from both.
 */

import { INK } from './ink.mjs';

/** Tiles per step at the height of a stroke and between two strokes. */
const PULL = 4.4;
const GLIDE = 0.9;
/** Steps of one stroke. The whole way takes two of them. */
const STROKE = 22;
const DASH = 9;
const GAP = 5;
/** Thickness of the line, in tiles. */
const THICK = 3;

/** Arrow head pointing down; turned for the line on its way. */
const HEAD = ['111111111', '011111110', '001111100', '000111000', '000010000'];
/** Solid tiles above a head, at the least. */
const SHAFT = 2;
/** Bracket over two lanes: its bar, and how far the ends turn down. */
const BAR = 2;
const TICK = 2;
/** Tiles between the upper edge of the line and the highest figure. */
export const HEADROOM = THICK + SHAFT + HEAD.length + 1 + BAR + TICK + 1;
/** Rows of the gate that closes when no pool has room. */
const GATE = 10;

export class Route {
  constructor() {
    /** Lane indexes; the index after the last lane is the dry one. */
    this.lanes = [];
    this.walked = 0;
    this.beat = 0;
    this.landed = true;
    /** False until the router has answered once. */
    this.open = false;
    /** Row of the line. The sentence above it may take two lines. */
    this.y = 12;
  }

  /** @param {number[]} lanes */
  go(lanes) {
    if (lanes.join() === this.lanes.join()) return;
    this.lanes = lanes;
    this.walked = 0;
    this.beat = 0;
    this.landed = lanes.length === 0;
  }

  /** Column of the arrow above a lane: the middle of its figure. */
  axis(scene, lane) {
    if (lane >= scene.lanes.length) return scene.deck.x;
    const pose = scene.poses?.[lane];
    // A lane can close while the arrow is on its way: its place is from the
    // last picture then, and the figure is gone already.
    const figure = scene.figures?.[lane];
    if (pose && figure) return pose.x + (figure.w >> 1);
    return (scene.edges[lane] + scene.edges[lane + 1]) >> 1;
  }

  /** First tile row the arrow must stay above. */
  roof(scene, lane) {
    if (lane >= scene.lanes.length) return scene.deck.y;
    return (scene.poses?.[lane]?.y ?? scene.floor) - 1;
  }

  /** Where the line turns down and where its head ends; no head on a deck without a place. */
  aim(scene) {
    const from = this.axis(scene, this.lanes[0]);
    const to = this.axis(scene, this.lanes[this.lanes.length - 1]);
    const roof = Math.min(...this.lanes.map((lane) => this.roof(scene, lane)));
    if (from === to) return { x: from, end: roof, from, to };
    return { x: (from + to) >> 1, end: roof - BAR - TICK - 1, from, to };
  }

  step(scene) {
    if (this.landed) return;
    const { x, end } = this.aim(scene);
    const way = x + Math.max(0, end - this.y);
    // Breaststroke: a pull that dies away in a glide.
    const phase = (this.beat % STROKE) / STROKE;
    this.beat += 1;
    this.walked += (GLIDE + (PULL - GLIDE) * (1 - phase) ** 1.6) * Math.max(1, way / (STROKE * 4.5));
    if (this.walked < way) return;
    this.landed = true;
    for (const lane of this.lanes) scene.answer(lane);
  }

  finish() { this.landed = true; }

  draw(scene) {
    const { grid } = scene;
    const { y } = this;
    if (!this.open) return;
    if (this.lanes.length === 0) {
      // Nowhere to go: the line stops on the deck in front of a closed gate.
      const stop = Math.round((scene.edges[1] - scene.edges[0]) * 0.6) + scene.edges[0];
      this.line(grid, 0, stop - 2, y + 3, INK.white);
      this.fill(grid, stop, y, 3, GATE, INK.white);
      return;
    }
    const { x, end, from, to } = this.aim(scene);
    const walked = this.landed ? Infinity : this.walked;
    this.line(grid, 0, Math.min(x - 1, walked), y, INK.hot);
    if (walked < x) { this.head(grid, Math.floor(walked), y + 1, false); return; }
    // On a phone the pool without a lane has its own row: the line leaves to the right.
    if (end <= y) { this.head(grid, x - 1, y + 1, false); return; }
    // The corner is always closed, wherever the last dash ended.
    this.fill(grid, x - 5, y, 4, THICK, INK.hot);
    const tip = Math.min(end, y + THICK + SHAFT + HEAD.length + Math.max(0, walked - x));
    this.fill(grid, x - 1, y, THICK, tip - HEAD.length - y, INK.hot);
    this.head(grid, x, tip - HEAD.length, true);
    if (from === to || !this.landed) return;
    this.fill(grid, from, end + 1, to - from + 1, BAR, INK.hot);
    for (const at of [from, to - 1]) this.fill(grid, at, end + 1, 2, BAR + TICK, INK.hot);
  }

  line(grid, from, to, y, ink) {
    for (let x = from; x <= to; x += 1) if (x % (DASH + GAP) < DASH) this.fill(grid, x, y, 1, THICK, ink);
  }

  fill(grid, x, y, w, h, ink) {
    for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) grid.tileAt(x + i, y + j, ink);
  }

  /** @param {number} x @param {number} y Middle column and first row, or first column and middle row. */
  head(grid, x, y, down) {
    HEAD.forEach((row, j) => {
      for (let i = 0; i < row.length; i += 1) {
        if (row[i] !== '1') continue;
        if (down) grid.tileAt(x + i - 4, y + j, INK.hot);
        else grid.tileAt(x + j, y + i - 4, INK.hot);
      }
    });
  }
}
