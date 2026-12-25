/**
 * The figures. They stand in the lanes like bathers: seven tenths of the body
 * dry and solid, one straight cut at the waterline, and the legs below it
 * moved sideways by one step, as a leg looks broken in a pool. The step never
 * changes and nothing in the figure wobbles; only its reflection does.
 */

import { GLYPH } from './cells.mjs';
import { INK } from './ink.mjs';

/** Tiles around a figure in which the water stays plain. */
export const CLEAR = 2;

const BROKEN = ['=', '-', '.'].map((char) => GLYPH[char]);

/** Sideways step of everything below the waterline, for a stroke width. */
export const stepOf = (stem) => Math.max(1, Math.round(stem * 0.36));

/**
 * @typedef {object} Pose
 * @property {number} x Left column.
 * @property {number} y Top tile row.
 * @property {number} cut First tile row under water.
 * @property {number} step Sideways shift below the cut.
 */

/**
 * Paints a figure and its reflection.
 * @param {import('./cells.mjs').CellGrid} grid
 * @param {{ w: number, h: number, on: (x: number, y: number) => boolean }} figure
 * @param {Pose} pose
 * @param {{ hot: boolean, time: number, floor: number }} scene
 */
export function paintFigure(grid, figure, { x, y, cut, step }, { hot, time, floor }) {
  const dry = hot ? INK.hot : INK.white;
  const wet = hot ? INK.hotWet : INK.wet;
  for (let j = 0; j < figure.h; j += 1) {
    const under = y + j >= cut;
    for (let i = 0; i < figure.w; i += 1) {
      if (figure.on(i, j)) grid.tileAt(x + i + (under ? step : 0), y + j, under ? wet : dry);
    }
  }
  const bottom = y + figure.h;
  if (bottom <= cut) return;
  // The bottom stroke once more, broken up: three rows, each fainter.
  const first = Math.ceil((bottom + 1) / 2);
  for (let k = 0; k < BROKEN.length; k += 1) {
    const row = first + k;
    if (row * 2 + 1 >= floor) return;
    // Rows sway more the deeper they lie, each a little behind the last.
    const sway = Math.round(Math.sin(time * 1.3 - k * 1.1) * (0.4 + k * 0.6));
    for (let i = k; i < figure.w - k; i += 1) {
      if (!figure.on(i, figure.h - 1)) continue;
      const at = x + step + i + sway;
      grid.put(at, row, BROKEN[k], k === 0 ? wet : hot ? INK.hotDim : INK.soft, grid.ground(at, row));
    }
  }
}
