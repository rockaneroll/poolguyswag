/**
 * How one cell of water looks. Two square tiles of one cell are lit one by
 * one, so the net of light has smooth edges; where both are equally bright
 * the cell is written with a character instead, denser the closer it comes
 * to the next brighter tone. From afar this is water, up close it is signs.
 */

import { GLYPH } from './cells.mjs';
import { DEPTHS, HOT_TONES, INK, TONES } from './ink.mjs';
import { hash } from './water.mjs';
import { whirl } from './whirl.mjs';

/** Edge between two depths, light side first. */
const EDGE = ['d2', 'd4', 'd6'].map((name) => GLYPH[name]);

/** Brightness at which each tone begins. */
const STEPS = [0.17, 0.42, 0.66, 0.9];

/** Characters from nearly the tone itself to nearly the next one. */
const RAMP = [' ', ' ', '.', ':', '-', '=', '+', '*', '#', '%'].map((char) => GLYPH[char]);

/** Left by groundAt: glyph of a seam in this cell, and the ground behind it. */
let seam = 0;
let next = 0;
let depthOf = 0;

/** Ground of a depth; the seams between two depths are dithered. */
export function groundAt({ top, floor, time }, x, y) {
  const span = (floor - top) / 3;
  const sway = Math.sin(x * 0.09 + time * 0.35) * 0.9 + Math.sin(x * 0.037 - time * 0.22) * 1.2;
  const at = y * 2 >= floor ? 3 : Math.max(0, Math.min(2.999, (y * 2 - top + sway) / span));
  const band = Math.floor(at);
  // Rows left until the next depth begins.
  const left = band < 3 ? Math.floor(((band + 1 - at) * span) / 2) : 9;
  seam = left < 3 ? EDGE[2 - left] : 0;
  next = DEPTHS[Math.min(3, band + 1)];
  depthOf = band;
  return DEPTHS[band];
}

const toneOf = (bright) => (bright < STEPS[0] ? 0 : bright < STEPS[1] ? 1 : bright < STEPS[2] ? 2 : bright < STEPS[3] ? 3 : 4);

/**
 * Brightness of one tile.
 * @param {number} down Tiles below the surface. @param {number} reach Tiles the light goes down.
 * @param {number} hush 0..1, how much the water keeps quiet here.
 */
function lit({ light, eyes, lanes, time }, x, y, lane, down, reach, bend, hush) {
  const depth = Math.min(1, down / reach);
  // Threads are broad under the surface and thin out on their way down.
  const far = light.far(x + bend * 6, y + bend * 2);
  let bright = Math.max(0, 1 - far / (light.broad * (1 - depth * 0.33)));
  bright = Math.min(1, bright * 1.15) * (1.04 - depth * 0.8) * hush;
  if (lanes[lane].hot && eyes[lane].reach > 0) {
    const eye = eyes[lane];
    const dx = x + 0.5 - eye.x;
    const dy = y + 0.5 - eye.y;
    if (Math.abs(dx) < eye.reach && Math.abs(dy) < eye.reach) {
      const { pull, arm } = whirl(dx, dy, eye.radius, eye.reach, time);
      bright = bright * (1 - pull) + arm * 0.88 * pull * hush;
    }
  }
  // Rings pass behind a figure, but they do not light up its holes.
  return bright + Math.min(0.5, Math.abs(bend) * 1.2) * hush * hush;
}

/**
 * Writes one cell of water.
 * @param {import('./lanes.mjs').Lanes} scene
 * @param {number} x @param {number} y Cell. @param {number} lane
 * @param {number} line Tile row of the surface in this column.
 */
export function shade(scene, x, y, lane, line) {
  const { grid, water } = scene;
  const ground = groundAt(scene, x, y);
  if (y * 2 >= scene.floor) {
    // The floor band carries text: a few grains and nothing that moves.
    grid.put(x, y, hash(x, y) > 0.965 ? GLYPH['.'] : 0, INK.faint, ground);
    return;
  }
  const hot = scene.lanes[lane].hot === true;
  const tones = (hot ? HOT_TONES : TONES)[depthOf];
  const edge = seam;
  const behind = next;
  const down = y * 2 - line;
  const reach = Math.max(8, (scene.floor - scene.top) * 0.92);
  const bend = water.awake > 0 ? water.slope(x, y) : 0;
  const hush = scene.hush(x, y * 2, lane);
  const lower = lit(scene, x, y * 2 + 1, lane, down + 1, reach, bend, hush);
  if (down < 0) {
    // The surface runs through the middle of this cell.
    grid.put(x, y, GLYPH.up, INK.air, tones[toneOf(lower)]);
    return;
  }
  const upper = lit(scene, x, y * 2, lane, down, reach, bend, hush);
  const a = toneOf(upper);
  const b = toneOf(lower);
  if (a !== b) {
    grid.put(x, y, GLYPH.up, tones[a], tones[b]);
    return;
  }
  if (a === 0) {
    if (edge) { grid.put(x, y, edge, behind, ground); return; }
    // Plain water: packed right under the surface, soon next to nothing.
    const dense = (0.95 * Math.exp(-down / 4.5) + 0.12) * (0.4 + hush * 0.6) + (upper / STEPS[0]) * 0.55 + (hash(x, y) - 0.5) * 0.12;
    grid.put(x, y, RAMP[Math.max(0, Math.min(9, Math.floor(dense * 10)))], tones[1], ground);
    return;
  }
  const from = STEPS[a - 1];
  const share = a === 4 ? 0.5 : (((upper + lower) / 2 - from) / (STEPS[a] - from));
  grid.put(x, y, RAMP[Math.max(0, Math.min(9, Math.floor(share * 10)))], a === 4 ? tones[3] : tones[a + 1], tones[a]);
}
