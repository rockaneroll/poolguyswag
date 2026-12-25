/**
 * The small answers of the page, all by one rule: what goes under water
 * stands one step aside. A pressed button breaks at its middle and springs
 * back; a copied command sends one ring through its button.
 */

import { moving, run, wake } from './motion.mjs';

const BUTTONS = '.copy, .act, [role="tab"]';
/** A tap can be shorter than a frame; the step stays long enough to be seen. */
const HOLD = 90;
const BACK = 80;
const TILE = 4;
/** Tiles the ring grows by in one step of the clock. */
const GROW = 1.3;

/** Lower half of a button, one step aside; the style sheet draws it. */
function initPress() {
  let pressed = null;
  let since = 0;
  const press = (button) => {
    pressed = button;
    since = performance.now();
    button.dataset.label = button.textContent;
    button.classList.remove('is-back');
    button.classList.add('is-pressed');
  };
  const release = () => {
    const button = pressed;
    if (!button) return;
    pressed = null;
    window.setTimeout(() => {
      button.classList.remove('is-pressed');
      if (!moving()) return;
      button.dataset.label = button.textContent;
      button.classList.add('is-back');
      window.setTimeout(() => button.classList.remove('is-back'), BACK);
    }, Math.max(0, HOLD - (performance.now() - since)));
  };
  const find = (event) => (event.target instanceof Element ? event.target.closest(BUTTONS) : null);
  document.addEventListener('pointerdown', (event) => {
    const button = find(event);
    if (button && event.button === 0) press(button);
  });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, release);
  document.addEventListener('keydown', (event) => {
    const button = event.key === 'Enter' || event.key === ' ' ? find(event) : null;
    if (button && !event.repeat) press(button);
  });
  document.addEventListener('keyup', release);
  window.addEventListener('blur', release);
}

/** One ring in square tiles, from the middle of a button to past its corners. */
class Ring {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.idle = true;
    this.r = 0;
  }

  fit() { return false; }

  start(button) {
    button.append(this.canvas);
    this.cols = Math.ceil(button.clientWidth / TILE);
    this.rows = Math.ceil(button.clientHeight / TILE);
    this.canvas.width = this.cols * TILE;
    this.canvas.height = this.rows * TILE;
    this.end = Math.hypot(this.cols, this.rows) / 2 + 3;
    this.r = 0;
    this.idle = false;
    wake();
  }

  step() { this.r += GROW; }

  draw() {
    const { ctx, cols, rows, r } = this;
    if (r > this.end) {
      this.idle = true;
      this.canvas.remove();
      return;
    }
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.fillStyle = '#1257FF';
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const far = Math.hypot(x + 0.5 - cols / 2, y + 0.5 - rows / 2);
        if (Math.abs(far - r) < 1.5) ctx.fillRect(x * TILE, y * TILE, TILE, TILE);
      }
    }
  }
}

function initRing() {
  const canvas = document.createElement('canvas');
  canvas.className = 'ring';
  canvas.setAttribute('aria-hidden', 'true');
  const ring = new Ring(canvas);
  run(canvas, ring);
  // The button says "Copied" first; the ring only follows the word.
  const watch = new MutationObserver((records) => {
    const { target } = records[0];
    // A half that still stands aside has to say the new word too.
    target.dataset.label = target.textContent;
    if (target.classList.contains('is-copied') && !records[0].oldValue?.includes('is-copied') && moving()) ring.start(target);
  });
  for (const button of document.querySelectorAll('.copy')) {
    watch.observe(button, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  }
}

/** The stop button also stops what the style sheet moves. */
function initStill() {
  const show = () => document.documentElement.classList.toggle('is-still', !moving());
  document.addEventListener('click', (event) => {
    // The clock answers the same click; look at it afterwards.
    if (event.target instanceof Element && event.target.closest('[data-water]')) window.setTimeout(show, 0);
  });
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', show);
  show();
}

export function initParts() {
  initPress();
  initRing();
  initStill();
}
