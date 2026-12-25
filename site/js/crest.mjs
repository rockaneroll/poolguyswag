/** What lies on the water: the line of the surface and the lane ropes. */

import { INK } from './ink.mjs';

/** Tiles over which the surface keeps one height. */
const PLATEAU = 4;

/**
 * Sets the surface of a lane. It is a drawn line: flat for at least four
 * tiles, then one tile up or down, never more. Through a figure and at the
 * rope it lies at the true level, so the level can be read there.
 * @param {number} i Lane.
 */
export function laySurface(scene, i) {
  const { edges, surface, still } = scene;
  const from = edges[i];
  const to = edges[i + 1];
  const rest = scene.row(scene.shown[i]);
  if (scene.shown[i] <= 0.002) { surface.fill(scene.floor, from, to); return; }
  const count = Math.floor((to - from) / PLATEAU);
  const heights = new Int8Array(count);
  const bound = new Int8Array(count).fill(9);
  const start = (k) => from + k * PLATEAU;
  const end = (k) => (k === count - 1 ? to : start(k + 1));
  for (let k = 0; k < count; k += 1) {
    if (k === count - 1 && count > 4) bound[k] = 0;
    for (let x = start(k); x < end(k); x += 1) if (still[x]) bound[k] = 0;
  }
  // Room to rise grows by one step for every plateau away from a fixed one.
  for (let k = 1; k < count; k += 1) bound[k] = Math.min(bound[k], bound[k - 1] + 1);
  for (let k = count - 2; k >= 0; k -= 1) bound[k] = Math.min(bound[k], bound[k + 1] + 1);
  for (let k = 0; k < count; k += 1) {
    let y = Math.round(scene.swell(start(k) + PLATEAU / 2, i));
    y = Math.max(-bound[k], Math.min(bound[k], y));
    heights[k] = k === 0 ? y : Math.max(heights[k - 1] - 1, Math.min(heights[k - 1] + 1, y));
    surface.fill(Math.min(rest + heights[k], scene.floor), start(k), end(k));
  }
}

/** One line of one tile, everywhere; yellow in the lane that is meant. */
export function crest(scene) {
  const { grid, surface, lane, lanes } = scene;
  for (let x = 0; x < grid.cols; x += 1) {
    const at = lane[x];
    if (at < 0 || scene.shown[at] <= 0.002) continue;
    grid.tileAt(x, surface[x], lanes[at].hot || lanes[at].picked ? INK.hot : INK.white);
  }
}

/** A lane rope: from the water, or from the coping of a drained lane, to the floor. */
export function rope(scene, x) {
  const { grid, surface, lane, lanes } = scene;
  if (x >= grid.cols) return;
  const top = (at) => (lane[at] >= 0 && scene.isDry(lane[at]) && lanes[lane[at]] ? scene.top : surface[at]);
  const line = Math.min(top(Math.max(0, x - 1)), top(Math.min(grid.cols - 1, x + 1)));
  // It hangs below the surface: a dry end would cut the line of the crest.
  for (let ty = line + 2; ty < scene.floor; ty += 1) {
    const beat = (((ty - scene.floor) % 6) + 6) % 6;
    if (beat === 5) continue;
    grid.tileAt(x, ty, INK.light);
  }
}
