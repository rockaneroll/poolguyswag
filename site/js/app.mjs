
/**
 * DOM controller for the pgs landing page (site/index.html).
 *
 * Wires the playground, the waste calculator, the copy buttons and the
 * install tabs. The real pgs core is loaded with dynamic import() from
 * ../core (see the deploy layout), so everything that does not need the
 * router keeps working if the core fails to load. What is drawn on canvases
 * starts from pool.mjs and only listens to what happens here.
 *
 * No network calls, no storage, no globals. Dynamic text only ever reaches
 * the page through textContent.
 */

import { createEngine, normalizeState, DEFAULT_STATE } from './engine.mjs';
import {
  estimateWaste,
  formatUsd,
  normalizeMonthlyInput,
  normalizeUsedInput,
  DEFAULT_PLANS,
} from './waste.mjs';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const COPIED_MS = 1600;
/** A failure says what to do instead, so it stays long enough to be read. */
const FAILED_MS = 6000;
/** Quiet time after the last change before a result is read out. */
const SAY_MS = 400;

const CORE_FAILED_MESSAGE = 'Route -> the live router could not load here. The output below is the static sample.';
const NO_PLAN_MESSAGE = '(enter a task to see a route)';

/** Playground sliders: field name -> formatter for the matching <output>. */
const PG_NUMBER_FIELDS = Object.freeze({
  claude5h: (value) => `${value}%`,
  claude7d: (value) => `${value}%`,
  codex5h: (value) => `${value}%`,
  codex7d: (value) => `${value}%`,
  deepseekBalance: (value) => `CN¥${value}`,
  apiLeft: (value) => `$${value}`,
  // The last day counts as six hours, as the router's own output says.
  apiExpiresDays: (value) => (value === 0 ? '6 hours' : `${value} ${value === 1 ? 'day' : 'days'}`),
});

/* ------------------------------------------------------------------ */
/* Small DOM helpers                                                   */
/* ------------------------------------------------------------------ */

/**
 * Creates a span with a class and plain text content.
 * @param {string} className
 * @param {string} text
 * @returns {HTMLSpanElement}
 */
function span(className, text) {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

/**
 * Sets textContent only when it changed, so live regions stay quiet.
 * @param {Element|null} element
 * @param {string} text
 */
function setText(element, text) {
  if (element && element.textContent !== text) element.textContent = text;
}

/**
 * Value of a named form control ('' when the control is missing).
 * @param {HTMLFormElement} form
 * @param {string} name
 * @returns {string}
 */
function fieldValue(form, name) {
  const control = form.elements.namedItem(name);
  return control && typeof control.value === 'string' ? control.value : '';
}

/* ------------------------------------------------------------------ */
/* 1. Playground                                                       */
/* ------------------------------------------------------------------ */

/**
 * Reads the playground form into a raw (not yet normalized) state.
 * @param {HTMLFormElement} form
 * @returns {object}
 */
function readPlaygroundState(form) {
  const pools = {};
  for (const box of form.querySelectorAll('input[name="pool"]')) pools[box.value] = box.checked;

  const state = {
    pools,
    type: fieldValue(form, 'type'),
    complexity: fieldValue(form, 'complexity'),
    allowPayg: form.elements.namedItem('allowPayg')?.checked === true,
    task: fieldValue(form, 'task'),
  };
  for (const name of Object.keys(PG_NUMBER_FIELDS)) state[name] = fieldValue(form, name);
  return state;
}

/**
 * Writes a state into the playground form.
 * @param {HTMLFormElement} form
 * @param {import('./engine.mjs').PlaygroundState} state
 */
function writePlaygroundState(form, state) {
  for (const box of form.querySelectorAll('input[name="pool"]')) box.checked = state.pools[box.value] === true;
  for (const radio of form.querySelectorAll('input[name="complexity"]')) radio.checked = radio.value === state.complexity;
  for (const name of Object.keys(PG_NUMBER_FIELDS)) {
    const control = form.elements.namedItem(name);
    if (control) control.value = String(state[name]);
  }
  const allow = form.elements.namedItem('allowPayg');
  if (allow) allow.checked = state.allowPayg;
  const type = form.elements.namedItem('type');
  if (type) type.value = state.type;
  const task = form.elements.namedItem('task');
  if (task) task.value = state.task;
}

/**
 * Updates the <output> next to each slider and disables the sliders of
 * pools that are not checked.
 * @param {HTMLFormElement} form
 * @param {import('./engine.mjs').PlaygroundState} state
 */
function updatePlaygroundControls(form, state) {
  for (const [name, format] of Object.entries(PG_NUMBER_FIELDS)) {
    setText(document.getElementById(`${name}-out`), format(state[name]));
  }
  for (const field of form.querySelectorAll('.field[data-pool]')) {
    const enabled = state.pools[field.dataset.pool] === true;
    field.classList.toggle('is-disabled', !enabled);
    for (const input of field.querySelectorAll('input')) input.disabled = !enabled;
  }
}

/**
 * Rebuilds the status badge list, one item per pool.
 * @param {Element|null} list
 * @param {object[]} pools Pools with a derived status.
 */
function renderBadges(list, pools) {
  if (!list) return;
  const items = pools.map((pool) => {
    const status = String(pool.status ?? 'UNKNOWN');
    const item = document.createElement('li');
    item.className = 'badge';
    item.dataset.status = status;
    // The name is heard, not seen: each status lies beside its pool's own label.
    item.dataset.pool = String(pool.id ?? '');
    item.append(span('badge-label', `${pool.label ?? pool.id ?? 'Pool'}: `), span('badge-status', status));
    return item;
  });
  list.replaceChildren(...items);
}

/**
 * Wires the playground form. The engine arrives later (or never).
 * @returns {{ setEngine: (engine: { run: Function }) => void, fail: () => void }}
 */
function initPlayground() {
  const form = document.getElementById('pg-form');
  const routeEl = document.getElementById('pg-route');
  const fail = () => {
    setText(routeEl, CORE_FAILED_MESSAGE);
    // A sentence, not a pool name: it is set small and may wrap.
    routeEl?.classList.add('is-long');
  };
  if (!form) return { setEngine() {}, fail };

  const planEl = document.getElementById('pg-plan');
  const badgesEl = document.getElementById('pg-badges');
  const resetButton = document.getElementById('pg-reset');

  /** @type {{ run: Function } | null} */
  let engine = null;
  let frame = 0;

  function render() {
    frame = 0;
    const state = normalizeState(readPlaygroundState(form));
    updatePlaygroundControls(form, state);
    if (!engine) return;

    let result;
    try {
      result = engine.run(state, new Date());
    } catch {
      engine = null;
      fail();
      return;
    }
    if (result.planText === '') setText(planEl, NO_PLAN_MESSAGE);
    setText(routeEl, result.routeLine);
    renderBadges(badgesEl, result.pools);
    // print.mjs sets the plan and the budget in type, stage.mjs draws the route.
    form.dispatchEvent(new CustomEvent('pgs:result', { detail: result }));
  }

  /** Coalesces bursts of input events into one render per frame. */
  function schedule() {
    if (!frame) frame = window.requestAnimationFrame(render);
  }

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', schedule);
  form.addEventListener('change', schedule);
  if (resetButton) {
    resetButton.addEventListener('click', () => {
      writePlaygroundState(form, DEFAULT_STATE);
      schedule();
    });
  }
  schedule();

  return {
    setEngine(next) {
      engine = next;
      schedule();
    },
    fail,
  };
}

/**
 * Loads the real pgs core from the deployed ./core directory.
 * @returns {Promise<import('./engine.mjs').EngineCore>}
 */
async function loadCore() {
  const [router, render, model, config, claude, codex, deepseek, manual] = await Promise.all([
    import('../core/router.mjs'),
    import('../core/render.mjs'),
    import('../core/model.mjs'),
    import('../core/config.mjs'),
    import('../core/probes/claude.mjs'),
    import('../core/probes/codex.mjs'),
    import('../core/probes/deepseek.mjs'),
    import('../core/probes/manual.mjs'),
  ]);
  return {
    plan: router.plan,
    renderBudget: render.renderBudget,
    renderPlan: render.renderPlan,
    withStatus: model.withStatus,
    DEFAULT_CONFIG: config.DEFAULT_CONFIG,
    buildClaudePools: claude.buildClaudePools,
    mapCodexRateLimits: codex.mapCodexRateLimits,
    mapDeepseekBalance: deepseek.mapDeepseekBalance,
    manualPool: manual.manualPool,
  };
}

/* ------------------------------------------------------------------ */
/* 2. Waste calculator                                                 */
/* ------------------------------------------------------------------ */

/**
 * Dollar amount without cents when it is a whole number ("$97", "$97.50").
 * @param {number} amount
 * @returns {string}
 */
function formatAmount(amount) {
  return formatUsd(amount).replace(/\.00$/, '');
}

/**
 * Wires the "How much quota you waste" calculator.
 * The units ("per month", "per year") are part of the markup, so only the
 * numbers are written here.
 */
function initWaste() {
  const form = document.getElementById('waste-form');
  if (!form) return;

  const monthEl = document.getElementById('waste-month');
  const yearEl = document.getElementById('waste-year');
  const shareEl = document.getElementById('waste-share');
  const sayEl = document.getElementById('waste-say');
  let saying = 0;

  /**
   * Input element of a named field, or null.
   * @param {string} name
   * @returns {HTMLInputElement|null}
   */
  function inputNamed(name) {
    const control = form.elements.namedItem(name);
    return control instanceof HTMLInputElement ? control : null;
  }

  /**
   * Recomputes the result from the fields.
   * @returns {import('./waste.mjs').WasteEstimate}
   */
  function update() {
    const plans = DEFAULT_PLANS.map((plan, index) => ({
      name: plan.name,
      monthlyUsd: fieldValue(form, `monthly-${index}`),
      usedPercent: fieldValue(form, `used-${index}`),
    }));
    const estimate = estimateWaste({ plans });

    estimate.rows.forEach((row, index) => {
      setText(document.getElementById(`used-${index}-out`), `${Math.round(row.usedPercent)}%`);
    });
    setText(monthEl, formatAmount(estimate.monthlyWasted));
    setText(yearEl, formatAmount(estimate.yearlyWasted));
    setText(shareEl, `${Math.round(estimate.wastedShare * 100)}%`);
    return estimate;
  }

  /**
   * Writes the normalized values (clamped; price rounded to cents, share to
   * a whole percent) back into the fields, then recomputes. Not run while
   * the user is still typing.
   */
  function normalizeFields() {
    DEFAULT_PLANS.forEach((_plan, index) => {
      const monthly = inputNamed(`monthly-${index}`);
      if (monthly) {
        const monthlyText = String(normalizeMonthlyInput(monthly.value));
        if (monthly.value !== monthlyText) monthly.value = monthlyText;
      }

      const used = inputNamed(`used-${index}`);
      if (used) {
        const usedText = String(normalizeUsedInput(used.value));
        if (used.value !== usedText) used.value = usedText;
      }
    });
    update();
  }

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', () => {
    update();
    // Dragging changes the amount many times a second; it is read out once.
    window.clearTimeout(saying);
    saying = window.setTimeout(() => {
      setText(sayEl, `${monthEl?.textContent} unused per month, ${yearEl?.textContent} per year.`);
    }, SAY_MS);
  });
  form.addEventListener('change', normalizeFields);
  // focusout is the bubbling form of blur.
  form.addEventListener('focusout', normalizeFields);
  update();
}

/* ------------------------------------------------------------------ */
/* 3. Copy buttons                                                     */
/* ------------------------------------------------------------------ */

/**
 * Copies text without the async clipboard API (older or locked-down browsers).
 * @param {string} text
 * @returns {boolean} True when the browser reports success.
 */
function legacyCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.tabIndex = -1;
  area.setAttribute('aria-hidden', 'true');
  // Set through the CSSOM (not a style attribute), which the page CSP allows.
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.opacity = '0';
  document.body.append(area);

  const previous = document.activeElement;
  let copied = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  return copied;
}

/**
 * Copies text to the clipboard.
 * @param {string} text
 * @returns {Promise<boolean>} True when the text was copied.
 */
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }
  return legacyCopy(text);
}

/**
 * Text a copy button points at ('' when there is nothing to copy).
 * @param {HTMLElement} button
 * @returns {string}
 */
function copySource(button) {
  if (button.dataset.copyText !== undefined) return button.dataset.copyText;
  const target = document.getElementById(button.dataset.copyTarget ?? '');
  return target ? (target.textContent ?? '').trim() : '';
}

/**
 * Live region for a copy button: the one next to it, or a shared one.
 * @param {HTMLElement} button
 * @returns {Element}
 */
function copyStatusRegion(button) {
  const nearby = button.parentElement?.querySelector('.sr-status');
  if (nearby) return nearby;

  let shared = document.getElementById('copy-status');
  if (!shared) {
    shared = document.createElement('span');
    shared.id = 'copy-status';
    shared.className = 'sr-status';
    shared.setAttribute('aria-live', 'polite');
    document.body.append(shared);
  }
  return shared;
}

/**
 * Wires every [data-copy-target] and [data-copy-text] button on the page.
 */
function initCopyButtons() {
  /** @type {WeakMap<HTMLElement, { label: string, timer: number }>} */
  const pending = new WeakMap();

  /**
   * Shows the result on the button and announces it, then restores the label.
   * @param {HTMLElement} button
   * @param {boolean} copied
   */
  function flash(button, copied) {
    const previous = pending.get(button);
    if (previous) window.clearTimeout(previous.timer);
    const label = previous ? previous.label : (button.textContent ?? 'Copy');
    const status = copyStatusRegion(button);

    // Both words are as wide as the button already is.
    button.textContent = copied ? 'Copied' : 'Failed';
    button.classList.toggle('is-copied', copied);
    status.textContent = copied ? 'Copied to clipboard' : 'Copy failed. Select the text and copy it by hand.';
    status.classList.toggle('is-shown', !copied);

    const timer = window.setTimeout(() => {
      button.textContent = label;
      button.classList.remove('is-copied');
      status.textContent = '';
      status.classList.remove('is-shown');
      pending.delete(button);
    }, copied ? COPIED_MS : FAILED_MS);
    pending.set(button, { label, timer });
  }

  document.addEventListener('click', (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    const button = origin?.closest('[data-copy-target], [data-copy-text]');
    if (!(button instanceof HTMLElement)) return;

    const text = copySource(button);
    if (text === '') return;
    copyText(text).then(
      (copied) => flash(button, copied),
      () => flash(button, false),
    );
  });
}

/* ------------------------------------------------------------------ */
/* 4. Tabs                                                             */
/* ------------------------------------------------------------------ */

/**
 * Wires one tablist: click, arrow keys, Home/End, roving tabindex.
 * @param {Element} tablist
 */
function initTablist(tablist) {
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  if (tabs.length === 0) return;

  /**
   * @param {Element} selected
   * @param {boolean} moveFocus
   */
  function select(selected, moveFocus) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      if (panel) panel.hidden = !active;
    }
    if (moveFocus) selected.focus();
  }

  tablist.addEventListener('click', (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    const tab = origin?.closest('[role="tab"]');
    if (tab && tabs.includes(tab)) select(tab, false);
  });

  tablist.addEventListener('keydown', (event) => {
    const current = tabs.indexOf(document.activeElement);
    if (current === -1) return;

    let next = -1;
    if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === -1) return;

    event.preventDefault();
    select(tabs[next], true);
  });
}

/**
 * Wires the install tabs.
 */
function initTabs() {
  for (const tablist of document.querySelectorAll('#install [role="tablist"]')) initTablist(tablist);
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

/**
 * Wires the page. Everything that does not need the pgs core starts first;
 * the playground joins once the core has loaded.
 * @returns {Promise<void>}
 */
async function start() {
  initCopyButtons();
  initTabs();
  initWaste();
  const playground = initPlayground();

  try {
    playground.setEngine(createEngine(await loadCore()));
  } catch {
    // The static sample output in the markup stays in place.
    playground.fail();
  }
}

if (typeof document !== 'undefined') {
  start().catch(() => {});
}
