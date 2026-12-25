/**
 * Entry point for everything drawn in character cells. The page is complete
 * without it: each canvas repeats in pictures what the text next to it says.
 */

import { initDrain } from './drain.mjs';
import { initFloat } from './float.mjs';
import { fineCells, initHero } from './hero.mjs';
import { initMotionButtons } from './motion.mjs';
import { initSpill } from './spill.mjs';
import { initStage } from './stage.mjs';

/** The drain is a wide picture without figures: about 180 cells across a laptop. */
const cellWidth = (w) => (w < 600 ? w / 72 : Math.max(6, w / 180));

/** Pointer events -> water, with the speed the pointer really had. */
function listen(area, canvas, scene) {
  let last = null;
  area.addEventListener('pointermove', (event) => {
    const box = canvas.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    if (last) scene.touch(x, y, x - last.x, y - last.y);
    last = { x, y };
  }, { passive: true });
  area.addEventListener('pointerleave', () => { last = null; });
}

async function start() {
  initMotionButtons();
  // The atlas is drawn from this font, so it has to be there first.
  await document.fonts.load('700 16px "JetBrains Mono"').catch(() => {});
  initHero(listen);
  initFloat();
  initStage(fineCells);
  initSpill(fineCells);
  initDrain(cellWidth);
}

start();
