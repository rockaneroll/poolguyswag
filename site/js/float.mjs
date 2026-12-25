/**
 * The float: one yellow and white marker for the whole page. It bobs at the
 * surface in the first screen, sinks along the depth wall as the page is
 * scrolled, wears its depth in metres on its band, and joins the whirl at
 * the main drain when the page ends.
 *
 * It is a progress marker, so its place always follows the real scroll
 * position. Only the bobbing stops with the rest of the water.
 *
 * Handing over to another picture:
 *
 *   dock({
 *     spot: () => ({ x, y, r }) | null,  // middle and radius, CSS px in the window;
 *                                        // null while there is no place for it
 *     hold: (on) => {},                  // true: you draw the float now
 *   });
 *
 * `hold(false)` is called at once, so a picture should draw its own float
 * until then and works without this module. From the moment `spot().y` comes
 * into the window near the end of the page, the float swims there and calls
 * `hold(true)`; when the page is scrolled back it calls `hold(false)` and
 * swims home. `floatTile` gives both the same drawing at any size.
 */

import { refresh, run, wake } from './motion.mjs';

const YELLOW = '#FFE04A';
const WET = '#EFD045';
const WHITE = '#FFFFFF';
const WET_WHITE = '#D5E2FF';
const FIGURES = '#020F38';

/** Page pixels per metre: the painted wall has a numeral every 720px, 0.6m. */
const METRE = 1200;
/** Seconds the way from the wall to the drain takes. */
const SWIM = 0.5;
/** Where on the way down the window the float ends up. */
const DEEPEST = 0.9;

/**
 * Which part of a round float covers a tile.
 * @param {number} i @param {number} j Tiles from the middle. @param {number} r Radius in tiles.
 * @param {number} [stretch] Tiles added in the middle: a pole instead of a ball.
 * @returns {'cap'|'band'|null}
 */
export function floatTile(i, j, r, stretch = 0) {
  const rest = Math.max(0, Math.abs(j) - stretch / 2);
  if (Math.hypot(i, rest) > r) return null;
  return Math.abs(j) < r * 0.42 + stretch / 2 ? 'band' : 'cap';
}

/** It has to stay inside the margin beside the text: a pole where that is slim. */
function sizeFor(w) {
  if (w < 1024) return { tile: 2, r: 4.1, across: 8, stretch: 16 };
  if (w < 1280) return { tile: 3, r: 6.4, across: 13, stretch: 0 };
  return { tile: 4, r: 6.4, across: 13, stretch: 0 };
}

let dockAt = null;
let marker = null;

/** Registers the picture that takes the float over at the end of the page. */
export function dock(place) {
  dockAt = place;
  place.hold(false);
  marker?.look();
}

class Float {
  constructor(canvas, wall) {
    this.canvas = canvas;
    this.wall = wall;
    this.ctx = canvas.getContext('2d');
    this.time = 0;
    this.lag = 0;
    this.pull = 0;
    /** 0 on the wall, 1 at the drain. */
    this.way = 0;
    this.held = false;
    this.idle = false;
    this.top = 0;
  }

  fit() {
    const w = document.documentElement.clientWidth;
    const size = sizeFor(w);
    this.width = w;
    this.height = window.innerHeight;
    this.surface = this.wall.getBoundingClientRect().top + window.scrollY;
    this.strip = this.wall.clientWidth;
    if (size.tile !== this.size?.tile) {
      this.size = size;
      this.dpr = Math.min(3, Math.max(1, Math.ceil(window.devicePixelRatio || 1)));
      // One tile to the right is for the step of what is under water.
      this.cols = size.across + 1;
      this.rows = size.across + size.stretch;
      /** From its middle down to where the water reaches: just under the band. */
      this.sit = Math.floor(this.rows * 0.25) * size.tile;
      this.canvas.width = this.cols * size.tile * this.dpr;
      this.canvas.height = this.rows * size.tile * this.dpr;
      this.canvas.style.width = `${this.cols * size.tile}px`;
      this.canvas.style.height = `${this.rows * size.tile}px`;
    }
    this.look();
    return true;
  }

  /** Reads the scroll position; every call may start the clock again. */
  look() {
    const end = Math.max(1, document.documentElement.scrollHeight - this.height);
    const top = Math.max(0, Math.min(end, window.scrollY));
    // The float trails the page a little, then catches up.
    this.pull += Math.max(-9, Math.min(9, (top - this.top) * 0.05));
    this.top = top;
    const first = Math.min(this.surface, this.height * 0.66) - this.sit;
    const last = this.height * DEEPEST;
    this.home = first + ((last - first) * top) / end;
    const spot = dockAt?.spot();
    if (spot) this.spot = spot;
    // The narrowest phones have no wall: there the drain keeps its own float.
    this.goal = spot && this.strip && top / end > 0.8 && spot.y < this.height - spot.r ? 1 : 0;
    this.idle = false;
    wake();
    refresh(this);
  }

  step() {
    this.time += 1 / 60;
    this.pull = (this.pull - this.lag * 0.045) * 0.86;
    this.lag = Math.max(-28, Math.min(28, this.lag + this.pull));
    if (this.goal !== this.way) {
      if (this.held) this.give(false);
      const move = 1 / 60 / SWIM;
      this.way = this.goal > this.way ? Math.min(1, this.way + move) : Math.max(0, this.way - move);
      if (this.way === 1) this.give(true);
    }
    const calm = Math.abs(this.pull) + Math.abs(this.lag) < 0.05;
    this.idle = calm && this.goal === this.way && (this.held || !this.afloat());
  }

  /** At the surface it never lies quite still. */
  afloat() { return this.top < this.height * 0.5; }

  settle() {
    this.lag = 0;
    this.pull = 0;
    this.time = 0;
    this.way = this.goal;
    if (this.held !== (this.way === 1)) this.give(this.way === 1);
  }

  give(on) {
    this.held = on;
    dockAt?.hold(on);
  }

  draw() {
    const { style } = this.canvas;
    // Not `hidden`: a canvas without a box counts as off screen, and then the
    // clock would never call for the way back.
    style.visibility = this.held || !this.strip ? 'hidden' : 'visible';
    if (this.held || !this.strip) { style.transform = 'none'; return; }
    const { tile, r, stretch } = this.size;
    const snap = (v) => Math.round(v / tile) * tile;
    const bob = this.afloat() ? Math.sin(this.time * 1.25) * tile * 1.3 : 0;
    let y = this.home - this.lag + bob;
    let x = this.width - (this.cols * tile) / 2;
    const depth = Math.max(0, y + this.top + this.sit - this.surface);
    let scale = 1;
    if (this.way > 0) {
      const spot = dockAt.spot() ?? this.spot;
      const t = this.way * this.way * (3 - 2 * this.way);
      x += (spot.x - x) * t;
      // After a jump to the top the drain is far away: come in from the edge.
      const from = Math.max(0, Math.min(this.height, spot.y));
      // It dives below the straight line, as a thing in a current would.
      y += (from - y) * t + Math.sin(t * Math.PI) * 24;
      scale += (spot.r / (r * tile) - 1) * t;
    }
    const left = snap(x - (this.cols * tile) / 2);
    const top = snap(y - (this.rows * tile) / 2);
    style.transform = `translate(${left}px, ${top}px)${scale === 1 ? '' : ` scale(${scale.toFixed(3)})`}`;
    // Tiles from the middle of the float down to the surface of the pool.
    const cut = Math.round((this.surface - this.top - top) / tile);
    this.paint(`${(depth / METRE).toFixed(1)}`, cut, stretch);
  }

  /** @param {string} text @param {number} cut First tile row under water. */
  paint(text, cut, stretch) {
    const key = `${text}|${Math.max(0, Math.min(99, cut))}`;
    if (key === this.shown) return;
    this.shown = key;
    const { ctx, cols, rows, dpr } = this;
    const { tile, r } = this.size;
    const px = tile * dpr;
    const middle = (cols - 2) / 2;
    const centre = (rows - 1) / 2;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (let j = 0; j < rows; j += 1) {
      const wet = j >= cut;
      // Half in, half out, it is broken like everything else in this pool.
      const aside = wet && cut > 0 ? 1 : 0;
      for (let i = 0; i < cols - 1; i += 1) {
        const part = floatTile(i - middle, j - centre, r, stretch);
        if (!part) continue;
        ctx.fillStyle = part === 'cap' ? (aside ? WET : YELLOW) : aside ? WET_WHITE : WHITE;
        ctx.fillRect((i + aside) * px, j * px, px, px);
      }
    }
    ctx.save();
    ctx.translate(((cols - 1) * px) / 2, (rows * px) / 2);
    if (stretch) ctx.rotate(Math.PI / 2);
    ctx.fillStyle = FIGURES;
    ctx.font = `700 ${(stretch ? 12 : tile * 3.6) * dpr}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(stretch ? text : `${text}m`, 0, (stretch ? 4.4 : tile * 1.3) * dpr);
    ctx.restore();
  }
}

export function initFloat() {
  const wall = document.querySelector('.wall');
  if (!wall || marker) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'float';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  marker = new Float(canvas, wall);
  marker.fit();
  run(canvas, marker);
  window.addEventListener('scroll', () => marker.look(), { passive: true });
  // The page grows and shrinks with its content, and the scale with it.
  new ResizeObserver(() => { marker.fit(); }).observe(document.body);
  window.addEventListener('resize', () => marker.fit());
}
