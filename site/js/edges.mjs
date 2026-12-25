/**
 * The line between two depths. Without scripts it is a still picture; here
 * the same picture is cut into columns of one sign each, and every column
 * rides on a slow swell in whole steps. Scrolling drives the swell, because
 * the page is the water the visitor moves through; it calms in a second.
 */

import { run } from './motion.mjs';

/** The picture: 640 x 80, signs of 8 x 16. */
const PICTURE = { w: 640, h: 80, sign: 8 };
const STEP = 8;
/** Steps a column can rise; the canvas is this much taller than the picture. */
const ROOM = 5;
/** Scrolling this many pixels in one frame is a full swell. */
const FAST = 70;
const CALM = 0.955;

class Edge {
  constructor(canvas, picture, color) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.time = canvas.dataset.phase * 3.1;
    this.energy = 0;
    this.way = 1;
    this.top = window.scrollY;
    // The picture is a mask: give it the colour of the water it belongs to.
    this.ink = document.createElement('canvas');
    this.ink.width = PICTURE.w;
    this.ink.height = PICTURE.h;
    const ink = this.ink.getContext('2d');
    ink.drawImage(picture, 0, 0, PICTURE.w, PICTURE.h);
    ink.globalCompositeOperation = 'source-in';
    ink.fillStyle = color;
    ink.fillRect(0, 0, PICTURE.w, PICTURE.h);
    this.color = color;
  }

  fit() {
    const w = this.canvas.clientWidth;
    if (!w || w === this.width) return false;
    this.width = w;
    this.canvas.width = w;
    this.canvas.height = PICTURE.h + ROOM * STEP;
    this.cols = Math.ceil(w / PICTURE.sign);
    /** Height each column was last drawn at. */
    this.shown = new Int8Array(this.cols).fill(-1);
    return true;
  }

  step() {
    this.time += 1 / 60;
    this.energy *= CALM;
  }

  /** The finished frame: water at rest, still not a ruled line. */
  settle() { this.energy = 0; }

  rise(x) {
    const { time, energy, way } = this;
    const calm = Math.sin(x * 0.09 + time * 1.2) * 0.8 + Math.sin(x * 0.037 - time * 0.75) * 0.7;
    const swell = Math.sin(x * 0.16 - time * 5 * way) + Math.sin(x * 0.061 + time * 3.1) * 0.8;
    return Math.max(0, Math.min(ROOM, Math.round(1 + calm * 0.75 + swell * energy * 2)));
  }

  draw() {
    // The one place that reads the scroll position, once for each picture.
    const top = window.scrollY;
    const moved = top - this.top;
    this.top = top;
    if (moved !== 0) this.way = Math.sign(moved);
    this.energy = Math.max(this.energy, Math.min(1, Math.abs(moved) / FAST));

    const { ctx, shown, ink } = this;
    const { h, w, sign } = PICTURE;
    const full = h + ROOM * STEP;
    ctx.fillStyle = this.color;
    for (let x = 0; x < this.cols; x += 1) {
      const rise = this.rise(x);
      if (rise === shown[x]) continue;
      shown[x] = rise;
      const y = (ROOM - rise) * STEP;
      ctx.clearRect(x * sign, 0, sign, full);
      ctx.drawImage(ink, (x * sign) % w, 0, sign, h, x * sign, y, sign, h);
      ctx.fillRect(x * sign, y + h, sign, full);
    }
  }
}

export async function initEdges() {
  const picture = new Image();
  picture.src = './art/edge.svg';
  try { await picture.decode(); } catch { return; }
  document.querySelectorAll('.playground, .install, .trust, .notify').forEach((section, i) => {
    const { backgroundColor } = getComputedStyle(section, '::before');
    const canvas = document.createElement('canvas');
    canvas.className = 'edge';
    canvas.dataset.phase = String(i);
    canvas.setAttribute('aria-hidden', 'true');
    const scene = new Edge(canvas, picture, backgroundColor);
    section.prepend(canvas);
    section.classList.add('has-edge');
    run(canvas, scene);
  });
}
