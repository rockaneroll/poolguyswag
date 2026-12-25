/**
 * The way of a prompt: one lane that runs straight from you to the native
 * CLI. pgs stands beside the lane. The two things that happen here take
 * turns and never touch: first a prompt swims across, then, when it is gone,
 * a reading of the quota comes back along a line of its own to pgs.
 */

import { CellGrid, GLYPH } from './cells.mjs';
import { INK, palette } from './ink.mjs';
import { Light } from './light.mjs';
import { run } from './motion.mjs';
import { shade } from './shade.mjs';

/** The colour of the section, for letters on white. */
const LABEL = INK.hole;
const WAKE = ['=', '~', '-', '~', '-', '-', '.', '-', '.', '.', ' ', '.'].map((char) => GLYPH[char]);

const PROMPT = ' refactor the auth module ';
/** Rows of its board. Upright, the words are real type on two lines: letters of one cell would be too small there. */
const BOARD = 3;
const BOARD_UPRIGHT = 5;
/** What pgs reads: the share used of each window, as in the sample. */
const READINGS = ['74%', '41%', '12%', '20%'];
/** Cells per second. */
const PROMPT_SPEED = 46;
const PROMPT_SPEED_UPRIGHT = 14;
const READING_SPEED = 24;
/** Seconds of still water after each of the two. */
const PAUSE = 0.7;
const REST = 1.4;
/** No drops fall in here. */
const CALM_WATER = { awake: 0, slope: () => 0 };

class Path {
  /** @param {HTMLCanvasElement} canvas @param {Record<string, HTMLElement>} labels */
  constructor(canvas, labels, reading, task, cellWidth) {
    this.labels = labels;
    this.reading = reading;
    this.task = task;
    this.time = 3.4;
    /** Seconds into the present turn, and how many turns there were. */
    this.turn = 0;
    this.count = 0;
    /** A still picture shows both halves of the turn, each half way. */
    this.still = true;
    // The water of the first screen, seen this deep down.
    this.grid = new CellGrid(canvas, palette({ air: '#020F38', water: '#0A3FCB', paint: '#8FB4FF', dim: '#2A5FE6', depths: ['#0B43D6', '#0935B4', '#072B95', '#062A8E'] }), cellWidth);
    this.water = CALM_WATER;
    this.lanes = [{ hot: false }];
    this.eyes = [{ reach: 0 }];
  }

  fit() {
    if (!this.grid.fit()) return false;
    const { cols, rows } = this.grid;
    this.upright = this.grid.canvas.clientWidth < 720;
    if (this.upright) {
      const from = 3;
      const wide = PROMPT.length + 4;
      const end = Math.min(rows - 16, 36);
      this.you = { x: from, y: 0, w: wide, h: 6 };
      this.cli = { x: from, y: end - 6, w: wide, h: 6 };
      this.lane = { x: from, y: 6, w: wide, h: end - 12 };
      this.pgs = { x: 46, y: 13, w: cols - 46 - 5, h: 6 };
      const turn = this.pgs.x + (this.pgs.w >> 1);
      this.wire = this.cells([[from + wide, end - 3], [turn, end - 3], [turn, this.pgs.y + this.pgs.h - 1]]);
      this.way = this.lane.h + BOARD_UPRIGHT + 3;
      this.speed = PROMPT_SPEED_UPRIGHT;
    } else {
      // The far board runs up to the wall of the pool.
      const strip = Math.floor(parseFloat(getComputedStyle(this.grid.canvas).getPropertyValue('--strip')) / this.grid.tile);
      const wide = Math.max(Math.ceil(236 / this.grid.tile), Math.round(cols * 0.19));
      const you = Math.max(18, Math.round(cols * 0.13));
      this.you = { x: 0, y: 1, w: you, h: 9 };
      this.cli = { x: cols - strip - wide, y: 1, w: wide, h: 9 };
      this.lane = { x: you, y: 1, w: this.cli.x - you, h: 9 };
      const x = Math.max(this.lane.x, Math.round(cols * 0.52));
      this.pgs = { x, y: rows - 8, w: Math.max(Math.ceil(112 / this.grid.tile), Math.round(cols * 0.1)), h: 5 };
      const turn = this.cli.x + (wide >> 1);
      // The line runs above the last line of the text beside it.
      const along = this.pgs.y + Math.round((22 * rows) / this.grid.canvas.clientHeight);
      this.wire = this.cells([[turn, 10], [turn, along], [x + this.pgs.w - 1, along]]);
      this.way = this.lane.w + PROMPT.length;
      this.speed = PROMPT_SPEED;
    }
    this.crossed = this.way / this.speed;
    this.read = this.wire.length / READING_SPEED;
    for (const [name, label] of Object.entries(this.labels)) this.place(label, this[name]);
    // The words beside the picture start level with the board of pgs.
    const { clientHeight } = this.grid.canvas;
    this.grid.canvas.parentElement.style.setProperty('--by', `${(this.pgs.y * clientHeight) / rows}px`);
    this.top = this.lane.y * 2;
    this.floor = (this.lane.y + this.lane.h) * 2;
    this.light = new Light(cols, rows, this.upright ? 12 : 15);
    return true;
  }

  /** Every cell between the corners of a line. */
  cells(corners) {
    const out = [];
    for (let k = 1; k < corners.length; k += 1) {
      const [x0, y0] = corners[k - 1];
      const [x1, y1] = corners[k];
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let i = 0; i < steps; i += 1) out.push([x0 + Math.sign(x1 - x0) * i, y0 + Math.sign(y1 - y0) * i]);
    }
    return out;
  }

  /** Names are real type on the page, set on the boards drawn here. */
  place(label, box) {
    const { tile } = this.grid;
    const cell = this.grid.canvas.clientHeight / this.grid.rows;
    label.style.left = `${box.x * tile}px`;
    label.style.top = `${box.y * cell}px`;
    label.style.width = `${box.w * tile}px`;
    label.style.height = `${box.h * cell}px`;
  }

  step() {
    this.still = false;
    this.time += 1 / 60;
    this.turn += 1 / 60;
    if (this.turn < this.crossed + PAUSE + this.read + REST) return;
    this.turn = 0;
    this.count += 1;
  }

  settle() { this.still = true; }

  /** Lit less than the pools: the brightest thing in this lane is the prompt. */
  hush() { return 0.62; }

  draw() {
    const { grid, lane, time } = this;
    grid.data.fill(0);
    this.light.frame(time, this.top);
    for (let y = lane.y; y < lane.y + lane.h; y += 1) {
      for (let x = lane.x; x < lane.x + lane.w; x += 1) shade(this, x, y, 0, this.top);
    }
    const walked = this.still ? this.way * 0.55 : this.turn * this.speed;
    this.task.hidden = true;
    if (walked < this.way) this.prompt(Math.floor(walked));
    this.ropes();
    this.quota();
    for (const box of [this.you, this.cli, this.pgs]) {
      for (let y = box.y; y < box.y + box.h; y += 1) {
        for (let x = box.x; x < box.x + box.w; x += 1) grid.put(x, y, GLYPH.full, INK.white, INK.white);
      }
    }
    grid.paint();
  }

  ropes() {
    const { grid, lane } = this;
    if (this.upright) {
      for (let ty = lane.y * 2; ty < (lane.y + lane.h) * 2; ty += 1) {
        if (ty % 6 === 5) continue;
        for (const x of [lane.x, lane.x + lane.w - 1]) grid.tileAt(x, ty, INK.white);
      }
      return;
    }
    for (let x = lane.x; x < lane.x + lane.w; x += 1) {
      if (x % 6 === 5) continue;
      grid.tileAt(x, lane.y * 2, INK.white);
      grid.tileAt(x, (lane.y + lane.h) * 2 - 1, INK.white);
    }
  }

  /** The prompt on its board, `at` cells out of your hands; it slides under both ends. */
  prompt(at) {
    const { grid, lane } = this;
    const x0 = this.upright ? lane.x + 2 : lane.x + at - PROMPT.length;
    const high = this.upright ? BOARD_UPRIGHT : BOARD;
    const y0 = this.upright ? lane.y + at - high : lane.y + (lane.h >> 1) - 1;
    const inside = (x, y) => x >= lane.x && x < lane.x + lane.w && y >= lane.y && y < lane.y + lane.h;
    for (let j = 0; j < high; j += 1) {
      for (let i = 0; i < PROMPT.length; i += 1) {
        const char = j === 1 && !this.upright ? GLYPH[PROMPT[i]] : GLYPH[' '];
        if (inside(x0 + i, y0 + j)) grid.put(x0 + i, y0 + j, char, LABEL, INK.white);
      }
    }
    if (this.upright) this.write(x0, y0, high);
    // The wake it leaves, spreading by one row as it fades.
    for (let k = 0; k < WAKE.length; k += 1) {
      const spread = 1 + (k >> 2);
      const marks = this.upright
        ? Array.from({ length: PROMPT.length >> 1 }, (_, i) => [x0 + i * 2 + (k & 1), y0 - 1 - (k >> 1)])
        : [[x0 - 1 - k, y0 + 1 - spread], [x0 - 1 - k, y0 + 1 + spread]];
      for (const [x, y] of marks) if (inside(x, y)) grid.put(x, y, WAKE[k], INK.white, INK.mid);
    }
  }

  /** The words on the upright board, cut off where the board slides under an end. */
  write(x, y, high) {
    const { task, grid, lane } = this;
    const row = grid.canvas.clientHeight / grid.rows;
    const over = Math.max(0, lane.y - y);
    const under = Math.max(0, y + high - lane.y - lane.h);
    task.hidden = over + under >= high;
    task.style.width = `${PROMPT.length * grid.tile}px`;
    task.style.height = `${high * row}px`;
    task.style.clipPath = `inset(${over * row}px 0 ${under * row}px)`;
    task.style.transform = `translate(${x * grid.tile}px, ${y * row}px)`;
  }

  /** The line is always there; a reading comes along it when the lane is empty. */
  quota() {
    const { grid, wire, upright } = this;
    const since = this.still ? this.read * 0.72 : this.turn - this.crossed - PAUSE;
    const place = wire[Math.floor(since * READING_SPEED)];
    const now = place && !this.covered(place) ? place : null;
    // The line leaves room for the figure that travels on it.
    const aside = 32 / grid.tile;
    wire.forEach(([x, y], i) => {
      if (i % 2 === 1 || (now && Math.abs(x - now[0]) < aside && Math.abs(y - now[1]) < aside * 0.4)) return;
      const level = wire[i][1] === (wire[i + 1] ?? wire[i - 1])[1];
      grid.put(x, y, level ? GLYPH.up : GLYPH.full, INK.wet, level ? INK.air : INK.wet);
    });
    // Where it is read: a flat head that touches the board of the CLI.
    const [hx, hy] = wire[0];
    for (let k = -2; k <= 2; k += 1) {
      if (upright) grid.tileAt(hx, hy * 2 + k, INK.wet);
      else grid.tileAt(hx + k, hy * 2, INK.wet);
    }
    this.carry(now);
  }

  /** Whether the figure would touch a board. */
  covered([x, y]) {
    const wide = 24 / this.grid.tile;
    const high = 14 / (this.grid.tile * 2);
    return [this.cli, this.pgs].some((box) => x + wide > box.x && x - wide < box.x + box.w && y + high >= box.y && y - high <= box.y + box.h);
  }

  /** The figure is real type, shown while it is clear of the boards at both ends. */
  carry(cell) {
    const { reading, grid } = this;
    reading.hidden = !cell;
    if (!cell) return;
    const word = READINGS[this.count % READINGS.length];
    if (reading.textContent !== word) reading.textContent = word;
    const row = grid.canvas.clientHeight / grid.rows;
    reading.style.transform = `translate(${Math.round((cell[0] + 0.5) * grid.tile) - 32}px, ${Math.round((cell[1] + 0.25) * row) - 14}px)`;
  }
}

async function start() {
  const canvas = document.getElementById('trust-path');
  const figure = canvas?.closest('figure');
  if (!canvas || !figure) return;
  const label = (name) => figure.querySelector(`.${name}`);
  // The atlas is drawn from this font, so it has to be there first.
  await document.fonts.load('700 16px "JetBrains Mono"').catch(() => {});
  const add = (name) => {
    const element = document.createElement('b');
    element.className = name;
    element.hidden = true;
    element.setAttribute('aria-hidden', 'true');
    figure.append(element);
    return element;
  };
  const reading = add('reading');
  const task = add('task-board');
  task.append('refactor the', document.createElement('br'), 'auth module');
  run(canvas, new Path(canvas, { you: label('you'), cli: label('cli'), pgs: label('by') }, reading, task, (w) => (w < 720 ? w / 72 : Math.max(6, w / 180))));
}

start();
