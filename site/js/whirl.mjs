/**
 * The open drain of the lane that expires: a small round grate in the wall
 * and the arms of water that turn into it.
 */

import { INK } from './ink.mjs';

const ARMS = 2;

/**
 * Brightness of the arms at a spot, and how much they own that spot.
 * @param {number} dx @param {number} dy Tiles from the middle of the grate.
 * @param {number} radius Of the grate. @param {number} reach Where the pull ends.
 * @param {number} time
 * @returns {{ pull: number, arm: number }}
 */
export function whirl(dx, dy, radius, reach, time) {
  const far = Math.hypot(dx, dy) + 0.01;
  const pull = Math.max(0, Math.min(1, ((reach - far) / (reach - radius)) * 2.2));
  const phase = Math.atan2(dy, dx) * ARMS + Math.log(far / radius) * 4.2 + time * 1.7;
  const wave = Math.sin(phase) * 0.5 + 0.5;
  // Thin arms outside, broad ones at the rim, where the water piles up.
  const arm = wave ** (1 + 1.5 * Math.min(1, (far - radius) / (reach - radius)));
  return { pull, arm };
}

/** The grate: a dark round hole behind square bars. */
export function grate(grid, cx, cy, radius) {
  const reach = Math.ceil(radius) + 1;
  // Too small for bars, a plain hole reads better.
  const open = radius < 5;
  // Two bars each way in a small grate, three in a large one.
  const from = radius < 7.4 ? 2 : 0;
  for (let j = -reach; j <= reach; j += 1) {
    for (let i = -reach; i <= reach; i += 1) {
      const far = Math.hypot(i, j);
      if (far > radius) continue;
      const bar = far < radius - 1.4 && !open && ((i + from) % 4 === 0 || (j + from) % 4 === 0);
      grid.tileAt(Math.floor(cx) + i, Math.floor(cy) + j, bar ? INK.hot : INK.hole);
    }
  }
}
