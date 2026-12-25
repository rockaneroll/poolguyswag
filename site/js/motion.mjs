/**
 * One clock for every moving picture on the page. A scene runs only while it
 * is on screen, the tab is visible, the visitor allows motion and nobody
 * pressed the stop button. Otherwise it shows one finished frame.
 */

const STEP_MS = 1000 / 60;
const MAX_STEPS = 3;
/** Work per picture, in ms, above which a scene gets every second beat only. */
const HEAVY = 7;
const LIGHT = 4.5;

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

/** @type {Set<{ scene: object, seen: boolean, owed: number, cost: number, slow: boolean }>} */
const scenes = new Set();
/** Scenes that know their size; the others have nothing to draw on yet. */
const fitted = new WeakSet();
let stopped = false;
let frame = 0;
let last = 0;
let owed = 0;
let beat = 0;

export const moving = () => !stopped && !reduced.matches;

function tick(time) {
  owed += Math.min(100, time - last);
  last = time;
  const steps = Math.min(MAX_STEPS, Math.floor(owed / STEP_MS));
  owed = steps === MAX_STEPS ? 0 : owed - steps * STEP_MS;
  frame = window.requestAnimationFrame(tick);
  if (steps === 0) return;
  beat += 1;
  let place = 0;
  for (const entry of scenes) {
    if (!entry.seen || entry.scene.idle) continue;
    place += 1;
    entry.owed = Math.min(MAX_STEPS, entry.owed + steps);
    // Two heavy scenes on one screen take turns.
    if (entry.slow && (beat + place) % 2 === 0) continue;
    work(entry);
  }
  if (place === 0) sync();
}

/**
 * Time goes on at one speed for everything; a slow machine only gets fewer
 * pictures of it: 30 a second instead of 60 that arrive late.
 */
function work(entry) {
  const from = performance.now();
  for (; entry.owed > 0; entry.owed -= 1) entry.scene.step();
  entry.scene.draw();
  entry.cost += (performance.now() - from - entry.cost) * 0.1;
  if (entry.cost > HEAVY) entry.slow = true;
  else if (entry.cost < LIGHT) entry.slow = false;
}

function sync() {
  const run = moving() && !document.hidden && [...scenes].some(({ seen, scene }) => seen && !scene.idle);
  if (run && !frame) {
    last = performance.now();
    owed = 0;
    frame = window.requestAnimationFrame(tick);
  } else if (!run && frame) {
    window.cancelAnimationFrame(frame);
    frame = 0;
  }
}

/** For a scene that was `idle` and has something to do again. */
export const wake = () => sync();

/** Draws a finished frame of a scene when the clock is not doing it. */
export function refresh(scene) {
  if (moving() || !fitted.has(scene)) return;
  scene.settle?.();
  scene.draw();
}

/**
 * Hands a scene to the clock.
 * @param {HTMLCanvasElement} canvas
 * @param {{ fit: () => boolean, step: () => void, draw: () => void, settle?: () => void, idle?: boolean }} scene
 *   While `idle` is true the scene costs nothing; call `wake` after clearing it.
 */
export function run(canvas, scene) {
  const entry = { scene, seen: false, owed: 0, cost: 0, slow: false };
  scenes.add(entry);
  new ResizeObserver(() => {
    if (!scene.fit()) return;
    fitted.add(scene);
    if (!moving()) scene.settle?.();
    scene.draw();
  }).observe(canvas);
  new IntersectionObserver(([{ isIntersecting }]) => {
    entry.seen = isIntersecting;
    sync();
  }, { rootMargin: '80px' }).observe(canvas);
}

/** Every stop button controls all the water, and all of them agree. */
export function initMotionButtons() {
  const buttons = [...document.querySelectorAll('[data-water]')];
  // The label itself changes, so the change is said once, for all of them.
  const status = document.createElement('p');
  status.className = 'sr-status';
  status.setAttribute('role', 'status');
  document.body.append(status);
  const show = () => {
    for (const button of buttons) {
      button.hidden = reduced.matches;
      button.textContent = stopped ? 'Let the water move' : 'Hold the water still';
    }
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      stopped = !stopped;
      status.textContent = stopped ? 'Water stopped' : 'Water moving';
      show();
      sync();
      // What was under way arrives: a level half risen would be a wrong number.
      for (const { scene } of scenes) refresh(scene);
    });
  }
  reduced.addEventListener('change', () => {
    show();
    sync();
    for (const { scene } of scenes) refresh(scene);
  });
  document.addEventListener('visibilitychange', sync);
  show();
}
