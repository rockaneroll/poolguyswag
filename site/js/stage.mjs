/**
 * The playground stage. The five sliders lie on the lanes, so dragging one is
 * dragging the water; the router's answer comes back as a route above them.
 */

import { INK } from './ink.mjs';
import { Lanes } from './lanes.mjs';
import { refresh, run } from './motion.mjs';
import { standingSize } from './numerals.mjs';
import { HEADROOM, Route } from './route.mjs';

/** Lane order on the stage. `used` fields count down from a full lane. */
const LANES = [
  { field: 'claude5h', box: 'claudePlan', pool: 'claude-plan', used: true },
  { field: 'claude7d', box: 'claudePlan', pool: 'claude-plan', used: true },
  { field: 'codex5h', box: 'codex', pool: 'codex', used: true },
  { field: 'codex7d', box: 'codex', pool: 'codex', used: true },
  { field: 'apiLeft', box: 'apiCredits', pool: 'claude-api', used: false },
];
const BOXES = { 'claude-plan': 'claudePlan', codex: 'codex', 'claude-api': 'apiCredits', deepseek: 'deepseek' };

/** Half a slider thumb: the level lines sit where the thumb's middle can go. */
const THUMB = 22;
/** Pixels between the sentence and anything drawn under it. */
const UNDER = 8;

/** Lanes a pool draws from; a pool without a window has the dry one. */
function lanesOf(poolId) {
  if (!poolId) return [];
  const lanes = LANES.flatMap((lane, i) => (lane.pool === poolId ? [i] : []));
  return lanes.length > 0 ? lanes : [LANES.length];
}

/** Water with weight: it starts late, runs past its level and swings back. */
const SPRING = 0.03;
const DRAG = 0.83;

/** One of the two arrows that say which way a lane can be pulled. */
const HINT = ['00100', '01110', '11111', '00100', '00100'];
/** Page width from which they show. */
const HINT_FROM = 720;

class Stage extends Lanes {
  speeds = LANES.map(() => 0);

  /** The hint stays until somebody has pulled a lane. */
  pulled = false;

  /** On a slim page the arrows would stand against the next figure and read as a sign of it. */
  slim = true;

  glide(i, goal) {
    const speed = (this.speeds[i] + (goal - this.shown[i]) * SPRING) * DRAG;
    const still = Math.abs(speed) + Math.abs(goal - this.shown[i]) < 0.0005;
    this.speeds[i] = still ? 0 : speed;
    // A lane that starts or stops tips: one end high, the other one low.
    if (Math.abs(speed) > 0.004) {
      this.water.push(this.edges[i] + 4, speed * 5, 4);
      this.water.push(this.edges[i + 1] - 5, speed * -5, 4);
    }
    return still ? goal - this.shown[i] : speed;
  }

  settle() {
    super.settle();
    this.speeds.fill(0);
  }

  /** A size that does not change under the hand: it has room at every level. */
  sizeOf(width) {
    const free = width - Math.round(this.grip.from / this.grid.tile) - 2;
    return standingSize(this.top - this.clear, Math.round((this.floor - this.top) * 0.3), free, 2);
  }

  /** The drain keeps to the right, clear of the figure. */
  eye(lane) {
    const width = this.edges[lane + 1] - this.edges[lane];
    const radius = Math.max(2.5, Math.min(width * 0.13, (this.floor - this.top) * 0.15));
    return this.eyeAt(lane, Math.floor(this.edges[lane + 1] - Math.max(radius + 1, width * 0.2)) + 0.5, radius);
  }

  /** The chosen lane answers the arrow: its water jumps beside the figure. */
  answer(lane) {
    if (lane >= this.lanes.length) return;
    const x = this.edges[lane + 1] - 6;
    this.water.push(x, 1.6, 5);
    this.water.splash(x, this.surface[x], 0.9);
  }

  /** The net stays away from the hint, too: white on white says nothing. */
  hush(x, y, lane) {
    if (lane === 0 && this.hinting() && x > this.edges[1] - this.spare - 3) return 0;
    return super.hush(x, y, lane);
  }

  hinting() {
    return !this.pulled && !this.slim && !this.lanes[0].off;
  }

  hint() {
    if (!this.hinting()) return;
    const { tile } = this.grid;
    const x = Math.round(this.edges[1] - this.grip.middle / tile) - 2;
    const line = this.row(this.shown[0]);
    const bob = Math.floor(this.time * 1.6) % 2;
    HINT.forEach((row, j) => {
      for (let i = 0; i < row.length; i += 1) {
        if (row[i] !== '1') continue;
        this.grid.tileAt(x + i, line - Math.ceil(this.grip.high / tile) - 7 - bob + j, INK.white);
        this.grid.tileAt(x + i, line + 7 + bob - j, INK.white);
      }
    });
  }
}

export function initStage(cellWidth) {
  const canvas = document.getElementById('pg-stage');
  const form = document.getElementById('pg-form');
  if (!canvas || !form) return;

  const slider = form.elements.namedItem('claude5h');
  const headline = document.getElementById('pg-route');
  const dry = document.getElementById('pg-dry');
  const px = (name) => parseFloat(getComputedStyle(slider).getPropertyValue(name)) || 0;
  const route = new Route();

  const scene = new Stage(canvas, {
    colors: { air: '#0B45DB', water: '#0A3FCB', paint: '#8FB4FF', dim: '#1F56DC', depths: ['#0A3FCB', '#0937B8', '#0830A4', '#062A8E'] },
    cellWidth,
    measure: ({ w }) => {
      scene.slim = w < HINT_FROM;
      const box = canvas.getBoundingClientRect();
      const rail = slider.getBoundingClientRect();
      const tab = px('--tab');
      const gap = px('--tab-gap');
      const inset = w < 1024 ? 6 : parseFloat(getComputedStyle(slider.parentElement).paddingLeft);
      scene.grip = { from: tab + gap + inset, middle: gap + tab / 2, high: px('--tab-high') };
      scene.spare = Math.ceil((tab + gap) / scene.grid.tile);
      const { tile } = scene.grid;
      keepClear();
      return {
        top: rail.top - box.top + THUMB,
        floor: rail.bottom - box.top - THUMB,
        left: rail.left - box.left,
        right: rail.left - box.left + rail.width * LANES.length,
        clear: (Math.ceil((px('--say') + UNDER) / tile) + HEADROOM) * tile,
        inset,
      };
    },
  });
  /** The line and the gate begin below the sentence, however many lines that takes. */
  const keepClear = () => {
    const { tile, cols } = scene.grid;
    if (!tile) return;
    const under = headline.offsetHeight;
    route.y = Math.ceil((under + UNDER) / tile);
    const home = canvas.getBoundingClientRect();
    const box = dry.getBoundingClientRect();
    const inside = box.width > 0 && box.top < home.bottom;
    // Without a place of its own the pool is beyond the right edge.
    scene.deck = inside
      ? { x: Math.round((box.left - home.left + box.width / 2) / tile), y: Math.floor((box.top - home.top) / tile) - 1, from: true }
      : { x: cols - 6, y: 0, from: false };
    scene.quiet = [headline, ...(inside ? [dry] : [])].map((text) => {
      const at = text.getBoundingClientRect();
      return { x0: (at.left - home.left) / tile - 2, x1: (at.right - home.left) / tile + 1, y0: (at.top - home.top) / tile - 2, y1: (at.bottom - home.top) / tile + 1 };
    });
  };
  scene.dive = {
    step: () => route.step(scene),
    finish: () => route.finish(),
    draw: () => {
      const { edges, grid } = scene;
      if (scene.deck.from) scene.basin(edges[LANES.length] + 1, grid.cols);
      route.draw(scene);
      scene.hint();
    },
  };
  // Until the router has answered, the page's own sample list counts.
  let status = Object.fromEntries([...document.querySelectorAll('#pg-badges li')].map(({ dataset }) => [dataset.pool, dataset.status]));

  const deepseek = form.querySelector('input[name="pool"][value="deepseek"]');
  const balance = document.getElementById('deepseekBalance-out');

  const read = () => LANES.map(({ field, box, pool, used }) => {
    const value = Number(form.elements.namedItem(field).value);
    const on = form.querySelector(`input[name="pool"][value="${box}"]`).checked;
    return { level: (used ? 100 - value : value) / 100, off: !on, hot: on && status[pool] === 'EXPIRING' };
  });

  const draw = scene.draw.bind(scene);
  scene.draw = () => {
    scene.lanes.forEach((lane, i) => { lane.picked = route.landed && route.lanes.includes(i); });
    draw();
  };
  scene.set(read(), true);
  form.addEventListener('input', () => { scene.set(read()); refresh(scene); });
  form.addEventListener('pgs:result', ({ detail }) => {
    status = Object.fromEntries((detail.pools ?? []).map((pool) => [pool.id, pool.status]));
    const chosen = detail.decision?.chosen?.poolId;
    // A pool name is a headline; the reason to wait is a sentence.
    headline.classList.toggle('is-long', !chosen);
    for (const pool of form.querySelectorAll('.pool')) {
      pool.classList.toggle('is-chosen', pool.querySelector('input[name="pool"]').value === BOXES[chosen]);
    }
    const [amount, note] = dry.children;
    amount.textContent = balance.textContent;
    amount.dataset.fill = balance.textContent;
    amount.hidden = !deepseek.checked;
    dry.classList.toggle('is-shut', !deepseek.checked);
    const open = form.elements.namedItem('allowPayg').checked ? 'no window' : 'locked';
    note.textContent = deepseek.checked ? open : 'closed';
    keepClear();
    scene.set(read());
    route.open = true;
    route.go(lanesOf(chosen));
    refresh(scene);
  });
  run(canvas, scene);
  // The first answer may have come before this module was ready: ask again.
  form.dispatchEvent(new Event('input'));

  form.addEventListener('input', (event) => {
    if (!event.isTrusted || !event.target.closest?.('.pull')) return;
    scene.pulled = true;
    refresh(scene);
  });
  let last = null;
  form.querySelector('.stage').addEventListener('pointermove', (event) => {
    const box = canvas.getBoundingClientRect();
    const spot = { x: event.clientX - box.left, y: event.clientY - box.top };
    if (last) scene.touch(spot.x, spot.y, spot.x - last.x, spot.y - last.y);
    last = spot;
  }, { passive: true });
}
