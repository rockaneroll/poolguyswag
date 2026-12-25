/** The first screen: five sample windows as lanes at their true levels. */

import { Lanes } from './lanes.mjs';
import { moving, run } from './motion.mjs';

/** Offset of an element inside another one, in CSS pixels. */
const topWithin = (element, parent) => element.getBoundingClientRect().top - parent.getBoundingClientRect().top;

/** Fine cells: about 280 across a laptop, 110 across a phone. */
export const fineCells = (w) => (w < 600 ? w / 110 : Math.max(5, w / 288));

/** Air kept between any text and the picture. */
const AIR = 40;

/**
 * Builds the scene on a canvas of the hero's size.
 * @param {HTMLCanvasElement} canvas
 */
export function heroScene(canvas) {
  const area = document.getElementById('top');
  const floor = document.getElementById('hero-floor');
  const title = document.getElementById('hero-title');
  const text = area.querySelector('.hero-text');
  const wall = document.querySelector('.wall');
  const scene = new Lanes(canvas, {
    colors: { air: '#1257FF', water: '#0B45DB', paint: '#8FB4FF', dim: '#2A5FE6', depths: ['#0D4BEB', '#0A3FCB', '#0833AC', '#062A8E'] },
    cellWidth: fineCells,
    measure: ({ w, h }) => {
      const stacked = w < 1024;
      const size = parseFloat(getComputedStyle(title).fontSize);
      const baseline = topWithin(title, area) + title.offsetHeight - size * 0.15;
      const under = topWithin(text, area) + text.offsetHeight;
      const clear = stacked ? under + 14 : baseline + AIR;
      return {
        top: stacked ? under + (topWithin(floor, area) - under) * 0.3 : Math.max(h * 0.537, clear + 50),
        floor: topWithin(floor, area),
        clear,
        // The outer rope hangs on the painted wall at the side of the page.
        right: w - parseFloat(getComputedStyle(floor).getPropertyValue('--strip') || '0'),
        inset: w < 600 ? undefined : parseFloat(getComputedStyle(title).left),
      };
    },
  });
  // The painted wall counts its depth from the same surface.
  const fit = scene.fit.bind(scene);
  scene.fit = () => {
    const changed = fit();
    if (changed && wall) wall.style.top = `${scene.top * scene.grid.tile}px`;
    return changed;
  };
  // The levels are read from the list on the page, so there is one source.
  scene.set([...floor.querySelectorAll('[data-left]')].map((item) => ({
    level: Number(item.dataset.left) / 100,
    hot: item.hasAttribute('data-expires'),
  })), true);
  return scene;
}

export function initHero(listen) {
  const canvas = document.getElementById('hero-water');
  const area = document.getElementById('top');
  if (!canvas || !area) return;
  const scene = heroScene(canvas);
  // Everything that has to be read is there already; only the water comes.
  if (moving()) scene.pour();
  run(canvas, scene);
  listen(area, canvas, scene);
}
