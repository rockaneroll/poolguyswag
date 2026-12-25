/**
 * What runs out: one pool as wide as the monthly spend, with the water of the
 * first screen. Each plan owns a stretch of it in proportion to its cost, and
 * the share that goes unused is a hole in the floor. What stands over a hole
 * is yellow, as everywhere on the page: it is the part that will be gone.
 */

import { CellGrid, GLYPH } from './cells.mjs';
import { crest, laySurface } from './crest.mjs';
import { INK, palette } from './ink.mjs';
import { Light } from './light.mjs';
import { moving, refresh, run } from './motion.mjs';
import { shade } from './shade.mjs';
import { estimateWaste } from './waste.mjs';
import { hash } from './water.mjs';

/** The dark water at the foot of the picture has the ground of the next section. */
const SEA = 24;
const FOAM = 25;
const FALL_RAMP = ['.', ':', "'", '|', '!', 'd2', 'd4', 'd6', 'full', 'full'].map((name) => GLYPH[name]);
/** That water begins as signs, like every other change of depth. */
const SHORE = ['.', ':', '=', 'd2', 'd4', 'd6'].map((name) => GLYPH[name]);

/** Thickness of the floor, in cells. */
const SLAB = 2;
/** Tile row of the calm surface; the style sheet cuts the amount at the same height. */
const REST = 2;
/** Pixels of dark water at the foot; the labels stand in it. */
const FOOT = 84;
/** Rows under the line of that water that foam and waves can reach. */
const SPRAY = 3;
/** Pixels between two labels, and between the last one and the edge of the text. */
const APART = 12;

/** Nothing swirls or splashes in here; the shader only has to be told so. */
const CALM_WATER = { awake: 0, slope: () => 0 };

const dollars = (amount) => `$${amount.toLocaleString('en-US', { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

class Spill {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} sum The amount; it stands in this pool, so the water keeps still around it.
   * @param {HTMLElement[]} labels One per plan, under its hole.
   */
  constructor(canvas, sum, labels, cellWidth) {
    this.sum = sum;
    this.labels = labels;
    this.grid = new CellGrid(canvas, [
      ...palette({ air: '#0833AC', water: '#0B45DB', paint: '#8FB4FF', dim: '#2A5FE6', depths: ['#0D4BEB', '#0A3FCB', '#0833AC', '#062A8E'] }),
      '#06267F', '#2F57C9',
    ], cellWidth);
    this.water = CALM_WATER;
    // Two kinds of water: what is used, and what runs out.
    this.lanes = [{ hot: false }, { hot: true }];
    this.eyes = [{ reach: 0 }, { reach: 0 }];
    /** Both are always full. */
    this.shown = [1, 1];
    this.top = REST;
    this.time = 5;
    this.plans = [];
    /** What the picture shows now; it follows `plans` in about 400 ms. */
    this.now = [];
  }

  row() { return REST; }

  /** @param {{ name: string, cost: number, unused: number, lost: number }[]} plans */
  set(plans) {
    this.plans = plans;
    if (this.now.length !== plans.length) this.now = plans.map((plan) => ({ ...plan }));
    if (this.grid.cols) { this.measure(); this.name(); }
  }

  fit() {
    const { grid } = this;
    if (!grid.fit()) return false;
    this.slab = Math.round(grid.rows * 0.42);
    this.floor = this.slab * 2;
    this.edges = [0, grid.cols];
    this.surface = new Float32Array(grid.cols);
    this.still = new Uint8Array(grid.cols);
    this.light = new Light(grid.cols, this.slab + 1, grid.canvas.clientWidth < 600 ? 14 : 24);
    this.measure();
    this.lay();
    this.name();
    return true;
  }

  /** Room the amount takes, in tiles; asks the page, so only when a number changed. */
  measure() {
    const { sum, grid: { tile } } = this;
    sum.style.setProperty('--line', `${(REST + 1) * tile}px`);
    this.box = {
      x0: sum.offsetLeft / tile,
      x1: (sum.offsetLeft + sum.offsetWidth) / tile + 3,
      y1: (sum.offsetTop + sum.offsetHeight * 0.8) / tile,
    };
    this.still.fill(0);
    this.still.fill(1, 0, Math.ceil(this.box.x1) + 2);
  }

  /** Where the holes are: from the first unused column of a plan to its end. */
  holes(plans) {
    const { cols } = this.grid;
    const total = plans.reduce((sum, plan) => sum + plan.cost, 0);
    let at = 0;
    return plans.map(({ cost, unused }) => {
      const width = total > 0 ? (cost / total) * cols : 0;
      const to = Math.round(at + width);
      const from = Math.round(to - width * unused);
      at += width;
      return { from, to };
    });
  }

  /** Turns dollars into columns. */
  lay() {
    const { cols } = this.grid;
    if (!cols) return;
    /** 1 over a hole; also the kind of water that stands there. */
    this.lane = new Uint8Array(cols);
    /** How hard it pours through a column: a big loss is a thick one. */
    this.force = new Float32Array(cols);
    this.holes(this.now).forEach(({ from, to }, i) => {
      this.lane.fill(1, from, to);
      this.force.fill(0.55 + 0.6 * this.now[i].unused, from, to);
    });
    /** The surface dips over a hole. */
    this.sag = Float32Array.from({ length: cols }, (_, x) => {
      let near = 0;
      for (let i = -6; i <= 6; i += 1) near += this.lane[Math.max(0, Math.min(cols - 1, x + i))];
      return (near / 13) * 1.4;
    });
  }

  /** Every label begins where its hole does, unless the next one needs the room. */
  name() {
    const { labels, plans, grid } = this;
    const holes = this.holes(plans);
    // The sum begins at the left edge of the text; the wall adds to the right one.
    let limit = grid.canvas.clientWidth - this.sum.offsetLeft - (parseFloat(getComputedStyle(this.sum).getPropertyValue('--strip')) || 0);
    for (let i = labels.length - 1; i >= 0; i -= 1) {
      const { lost } = plans[i];
      const label = labels[i];
      label.hidden = lost === 0;
      if (lost === 0) continue;
      label.lastChild.textContent = dollars(lost);
      const x = Math.min(holes[i].from * grid.tile, limit - label.offsetWidth);
      label.style.left = `${Math.max(this.sum.offsetLeft, Math.round(x))}px`;
      limit = x - APART;
    }
    // Large cells throw the foam further: it has to end above the labels.
    const words = Math.min(...labels.map((label) => (label.hidden ? Infinity : label.offsetTop)));
    this.sea = Math.min(grid.rows - Math.round(FOOT / grid.tile / 2), Math.floor((words - 6) / grid.tile / 2) - SPRAY);
  }

  step() {
    this.time += 1 / 60;
    let moved = false;
    this.now.forEach((now, i) => {
      const goal = this.plans[i];
      for (const key of ['cost', 'unused']) {
        const way = goal[key] - now[key];
        if (way === 0) continue;
        now[key] = Math.abs(way) < (key === 'cost' ? 0.2 : 0.002) ? goal[key] : now[key] + way * 0.16;
        moved = true;
      }
    });
    if (moved) this.lay();
  }

  /** How far the surface wants to be from its level at a column, in tiles. */
  swell(x) {
    const { time } = this;
    return Math.sin(x * 0.1 + time * 1.25) * 0.9 + Math.sin(x * 0.06 - time * 0.8) * 0.6 + this.sag[Math.min(this.sag.length - 1, Math.floor(x))];
  }

  /** 0 at the amount and two tiles around it, 1 in open water. */
  hush(x, y) {
    const { x0, x1, y1 } = this.box;
    const near = (Math.max(x0 - x, x - x1, y - y1, 0) - 2) / 4;
    return near <= 0 ? 0 : near >= 1 ? 1 : near * near * (3 - 2 * near);
  }

  draw() {
    const { grid, lane, surface, slab } = this;
    grid.data.fill(0);
    this.light.frame(this.time);
    laySurface(this, 0);
    for (let x = 0; x < grid.cols; x += 1) {
      const line = surface[x];
      for (let y = line >> 1; y < slab; y += 1) shade(this, x, y, lane[x], line);
      for (let y = slab; y < grid.rows; y += 1) this.under(x, y);
    }
    crest(this);
    grid.paint();
  }

  /** The floor, and what falls through it. */
  under(x, y) {
    const { grid, slab, sea, time } = this;
    const open = this.lane[x] === 1;
    if (y < slab + SLAB && !open) { grid.put(x, y, GLYPH.full, INK.white, INK.white); return; }
    const wave = Math.sin(x * 0.17 + time * 1.3) * 0.5 + Math.sin(x * 0.07 - time * 0.8) * 0.6;
    const deep = y - sea - Math.round(wave);
    if (deep >= 0) {
      const foam = open && deep < 2 && hash(x, y + Math.floor(time * 9)) > 0.35 + deep * 0.2;
      if (foam) grid.put(x, y, hash(x, y) > 0.5 ? GLYPH.d2 : GLYPH.d4, INK.hot, SEA);
      else grid.put(x, y, deep < 3 && hash(x, y) > 0.7 ? GLYPH['-'] : 0, FOAM, SEA);
    } else if (open) this.fall(x, y);
    else if (deep >= -SHORE.length) grid.put(x, y, SHORE[SHORE.length + deep], SEA, INK.air);
  }

  /** Falling water: streaks that belong to a column and only move down. */
  fall(x, y) {
    const drift = y - this.time * (15 + hash(x, 3) * 9);
    const streak = hash(x, Math.floor(drift / 5)) * 0.62 + hash(x, Math.floor(drift)) * 0.38;
    const light = Math.min(1, streak * 1.1 * this.force[x]);
    const step = Math.min(FALL_RAMP.length - 1, Math.floor(light * FALL_RAMP.length));
    this.grid.put(x, y, FALL_RAMP[step], light > 0.3 ? INK.hot : INK.hotWet, INK.air);
  }

  settle() {
    this.now = this.plans.map((plan) => ({ ...plan }));
    this.lay();
  }
}

/** "Claude $45": the first word of a plan and what it loses. */
function makeLabel(name) {
  const label = document.createElement('p');
  label.className = 'loses';
  const amount = document.createElement('b');
  label.append(`${name.split(' ')[0]} `, amount);
  return label;
}

export function initSpill(cellWidth) {
  const canvas = document.getElementById('waste-spill');
  const form = document.getElementById('waste-form');
  const month = document.getElementById('waste-month');
  if (!canvas || !form || !month) return;
  const names = ['Claude plan', 'Codex plan', 'API credits'];
  const labels = names.map(makeLabel);
  canvas.parentElement.append(...labels);
  const scene = new Spill(canvas, month.parentElement, labels, cellWidth);
  const value = (name) => form.elements.namedItem(name).value;

  const update = () => {
    // The rows of the sum above, so labels and total can never disagree.
    const { rows } = estimateWaste({
      plans: names.map((name, i) => ({ name, monthlyUsd: value(`monthly-${i}`), usedPercent: value(`used-${i}`) })),
    });
    scene.set(rows.map(({ name, monthlyUsd, usedPercent, wastedUsd }) => (
      { name, cost: monthlyUsd, unused: 1 - usedPercent / 100, lost: wastedUsd })));
    refresh(scene);
  };
  /** The amount can grow to five figures; the type gives way, not the page. */
  const size = () => {
    const text = month.textContent ?? '';
    const sum = month.parentElement;
    if (scene.lane && text !== sum.dataset.sunk && moving()) sum.classList.add('is-filling');
    sum.dataset.sunk = text;
    month.parentElement.style.setProperty('--figures', String(Math.max(3, text.length)));
    if (scene.lane) update();
  };
  // One filling at a time: a dragged slider must not keep the figures empty.
  month.addEventListener('animationend', () => month.parentElement.classList.remove('is-filling'));
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  new MutationObserver(size).observe(month, { childList: true, characterData: true, subtree: true });
  size();
  update();
  run(canvas, scene);
}
