
/**
 * DOM controller for the pgs landing page (site/index.html).
 *
 * Wires the hero terminal animation, the playground, the waste calculator,
 * copy buttons, install tabs and demo chapters. The real pgs core is loaded
 * with dynamic import() from ../core (see the deploy layout), so everything
 * that does not need the router keeps working if the core fails to load.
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
  MAX_MONTHLY_USD,
} from './waste.mjs';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const HERO_BUDGET_COMMAND = 'pgs budget --demo';
const HERO_PLAN_COMMAND = 'pgs plan --demo --show-task "refactor the auth module" --complexity complex';

const TYPE_MS = 28;
const LINE_MS = 35;
const PROMPT_MS = 500;
const ENTER_MS = 260;
const RESUME_MS = 120;
const HOLD_AFTER_BUDGET_MS = 1400;
const HOLD_AFTER_PLAN_MS = 4000;

const COPIED_MS = 1600;
const CHAPTER_CYCLE_MS = 7000;

const CORE_FAILED_MESSAGE = 'Route -> the live router could not load here. The output below is the static sample.';
const NO_PLAN_MESSAGE = '(enter a task to see a route)';

/** Quoted strings, usage bar blocks and status words inside pgs output. */
const OUTPUT_TOKENS = /"[^"]*"|[█░]+|\b(?:CALM|WARM|TIGHT|EXPIRING|EXHAUSTED|UNKNOWN)\b/g;

/** Quoted parts of a command; the closing quote is optional while it is being typed. */
const COMMAND_TOKENS = /"[^"]*"?/g;

const TABLE_HEADER = /^POOL\s.*STATUS\s*$/;
const META_LINE = /^\S.* · .*demo data\s*$/;

/** Leading pieces of an output line: [pattern with (indent)(label) groups, class]. */
const LEAD_RULES = Object.freeze([
  [/^(\s*)(Fallbacks(?:,? in order)?|Why|Skipped|Task|Use|Run|Route)(?=[\s:]|$)/, 't-bold'],
  [/^(\s+)(why|then|skip|task|use|run|warn|wait)(?=\s|$)/, 't-dim'],
  [/^(\s*)([-*•›]|\d+\.)(?=\s)/, 't-dim'],
]);

/** Playground sliders: field name -> formatter for the matching <output>. */
const PG_NUMBER_FIELDS = Object.freeze({
  claude5h: (value) => `${value}%`,
  claude7d: (value) => `${value}%`,
  codex5h: (value) => `${value}%`,
  codex7d: (value) => `${value}%`,
  deepseekBalance: (value) => `CN¥${value}`,
  apiLeft: (value) => `$${value}`,
  apiExpiresDays: (value) => `${value} ${value === 1 ? 'day' : 'days'}`,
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

/**
 * Lines of a text block without trailing blank lines.
 * @param {string} text
 * @returns {string[]}
 */
function toLines(text) {
  const lines = String(text).split('\n');
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

/* ------------------------------------------------------------------ */
/* 1. Terminal colorizer                                               */
/* ------------------------------------------------------------------ */

/**
 * Appends `text` to `parent`, wrapping every match of `pattern` in a span.
 * @param {Node & ParentNode} parent
 * @param {string} text
 * @param {RegExp} pattern Global pattern.
 * @param {(token: string) => string} classFor Class name for a matched token.
 */
function appendTokens(parent, text, pattern, classFor) {
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parent.append(text.slice(last, match.index));
    parent.append(span(classFor(match[0]), match[0]));
    last = match.index + match[0].length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

/**
 * Class for a token found by OUTPUT_TOKENS.
 * @param {string} token
 * @returns {string}
 */
function outputTokenClass(token) {
  if (token.startsWith('"')) return 't-str';
  if (token.startsWith('█') || token.startsWith('░')) return 't-bar';
  return `t-${token.toLowerCase()}`;
}

/**
 * Appends one colorized line of pgs output.
 * @param {Node & ParentNode} parent
 * @param {string} line
 */
function paintOutputLine(parent, line) {
  if (line.startsWith('Burn first')) {
    parent.append(span('t-burn', line));
    return;
  }
  if (TABLE_HEADER.test(line)) {
    parent.append(span('t-bold', line));
    return;
  }
  if (META_LINE.test(line)) {
    parent.append(span('t-dim', line));
    return;
  }

  let rest = line;
  for (const [pattern, className] of LEAD_RULES) {
    const match = pattern.exec(line);
    if (!match) continue;
    if (match[1]) parent.append(match[1]);
    parent.append(span(className, match[2]));
    rest = line.slice(match[0].length);
    break;
  }
  appendTokens(parent, rest, OUTPUT_TOKENS, outputTokenClass);
}

/**
 * Appends a fish-style prompt followed by a command.
 * @param {Node & ParentNode} parent
 * @param {string} command
 * @param {boolean} caret Show the typing caret after the command.
 * @returns {{ commandEl: HTMLSpanElement, caretEl: HTMLSpanElement|null }}
 */
function paintPromptLine(parent, command, caret) {
  parent.append(
    span('p-user t-prompt', 'you@laptop'),
    ' ',
    span('p-path t-path', '~/my-app'),
    span('p-git t-git', ' (main)'),
    span('p-sym', '>'),
    ' ',
  );
  const commandEl = span('p-cmd t-cmd', '');
  appendTokens(commandEl, command, COMMAND_TOKENS, () => 't-str');
  parent.append(commandEl);
  let caretEl = null;
  if (caret) {
    caretEl = span('t-caret', '');
    caretEl.setAttribute('aria-hidden', 'true');
    parent.append(caretEl);
  }
  return { commandEl, caretEl };
}

/**
 * @typedef {string | { command: string, caret?: boolean }} TermLine
 * A plain string is pgs output; an object is a prompt line with a command.
 */

/**
 * Replaces the content of a terminal <code> element with colorized lines.
 * Builds spans with createElement and textContent only.
 * @param {Element|null} codeEl
 * @param {string | TermLine[]} lines Text block or list of lines.
 */
function paint(codeEl, lines) {
  if (!codeEl) return;
  const list = typeof lines === 'string' ? lines.split('\n') : lines;
  const fragment = document.createDocumentFragment();
  list.forEach((line, index) => {
    if (index > 0) fragment.append('\n');
    if (typeof line === 'string') paintOutputLine(fragment, line);
    else paintPromptLine(fragment, line.command, line.caret === true);
  });
  codeEl.replaceChildren(fragment);
}

/* ------------------------------------------------------------------ */
/* 2. Hero animation                                                   */
/* ------------------------------------------------------------------ */

/**
 * @typedef {object} HeroStep
 * @property {string} command Command that gets typed.
 * @property {string[]} output Lines printed after it.
 * @property {number} hold Pause after the output, in ms.
 */

/**
 * @typedef {object} HeroFrame
 * One incremental change to the hero terminal.
 * @property {'reset'|'idle'|'type'|'line'|'prompt'} kind
 *   reset: clear the terminal and show a fresh prompt; idle: change nothing;
 *   type: add one character to the command; line: print one output line;
 *   prompt: blank line plus a fresh prompt.
 * @property {string} [text] Character (type) or output line (line).
 * @property {number} wait Pause after the frame, in ms.
 */

/**
 * Endless sequence of animation frames: type, print, hold, clear, repeat.
 * Each frame only describes what to append; the terminal is cleared once
 * per loop by the 'reset' frame.
 * @param {HeroStep[]} steps
 * @returns {Generator<HeroFrame, never, void>}
 */
function* heroFrames(steps) {
  while (true) {
    let first = true;
    for (const step of steps) {
      // After a previous step the fresh prompt is already on screen.
      yield { kind: first ? 'reset' : 'idle', wait: PROMPT_MS };
      first = false;
      for (let typed = 1; typed <= step.command.length; typed += 1) {
        const wait = typed === step.command.length ? ENTER_MS : TYPE_MS;
        yield { kind: 'type', text: step.command[typed - 1], wait };
      }
      for (const line of step.output) yield { kind: 'line', text: line, wait: LINE_MS };
      yield { kind: 'prompt', wait: step.hold };
    }
  }
}

/**
 * Adds one character to an element, extending its last text node if any.
 * @param {Element} parent
 * @param {string} char
 */
function appendChar(parent, char) {
  const last = parent.lastChild;
  if (last instanceof Text) last.appendData(char);
  else parent.append(char);
}

/**
 * Incremental writer for the hero terminal: applies one HeroFrame by
 * appending nodes, and only clears the element on a 'reset' frame.
 * @param {Element} codeEl
 * @returns {(frame: HeroFrame) => void}
 */
function createHeroWriter(codeEl) {
  /** @type {HTMLSpanElement|null} Command span being typed. */
  let commandEl = null;
  /** @type {HTMLSpanElement|null} Open quoted string inside the command. */
  let quoteEl = null;
  /** @type {HTMLSpanElement|null} */
  let caretEl = null;

  function closeCommand() {
    if (caretEl) caretEl.remove();
    commandEl = null;
    quoteEl = null;
    caretEl = null;
  }

  /** @param {Node & ParentNode} parent */
  function openPrompt(parent) {
    ({ commandEl, caretEl } = paintPromptLine(parent, '', true));
    quoteEl = null;
  }

  /** @param {string} char */
  function typeChar(char) {
    if (!commandEl) return;
    if (quoteEl) {
      appendChar(quoteEl, char);
      if (char === '"') quoteEl = null;
    } else if (char === '"') {
      quoteEl = span('t-str', char);
      commandEl.append(quoteEl);
    } else {
      appendChar(commandEl, char);
    }
  }

  return function apply(frame) {
    if (frame.kind === 'idle') return;
    if (frame.kind === 'type') {
      typeChar(frame.text ?? '');
      return;
    }
    closeCommand();
    if (frame.kind === 'reset') {
      codeEl.replaceChildren();
      openPrompt(codeEl);
      return;
    }
    const fragment = document.createDocumentFragment();
    if (frame.kind === 'line') {
      fragment.append('\n');
      paintOutputLine(fragment, frame.text ?? '');
    } else {
      fragment.append('\n\n');
      openPrompt(fragment);
    }
    codeEl.append(fragment);
  };
}

/**
 * The complete, static frame shown under reduced motion.
 * @param {HeroStep[]} steps
 * @returns {TermLine[]}
 */
function heroFinalFrame(steps) {
  /** @type {TermLine[]} */
  const lines = [];
  steps.forEach((step, index) => {
    if (index > 0) lines.push('');
    lines.push({ command: step.command }, ...step.output);
  });
  return lines;
}

/**
 * Starts the looping hero terminal demo.
 * Pauses on the toggle, off-screen and in hidden tabs; under reduced motion
 * it renders the final frame once and runs no timers.
 * @param {{ run: Function }} engine Playground engine.
 * @param {MediaQueryList} reducedMotion
 */
function initHero(engine, reducedMotion) {
  const codeEl = document.getElementById('hero-term');
  const toggle = document.getElementById('hero-toggle');
  if (!codeEl) return;

  const result = engine.run({ ...DEFAULT_STATE, complexity: 'complex' }, new Date());
  /** @type {HeroStep[]} */
  const steps = [
    { command: HERO_BUDGET_COMMAND, output: toLines(result.budgetText), hold: HOLD_AFTER_BUDGET_MS },
    { command: HERO_PLAN_COMMAND, output: toLines(result.planText), hold: HOLD_AFTER_PLAN_MS },
  ];
  const scroller = codeEl.closest('pre');
  const write = createHeroWriter(codeEl);

  let frames = heroFrames(steps);
  let timer = 0;
  let userPaused = false;
  let onScreen = true;

  const shouldRun = () => !userPaused && onScreen && !document.hidden && !reducedMotion.matches;

  function tick() {
    const frame = frames.next().value;
    write(frame);
    if (scroller && frame.kind !== 'idle') scroller.scrollTop = scroller.scrollHeight;
    timer = window.setTimeout(tick, frame.wait);
  }

  function sync() {
    const run = shouldRun();
    if (run && !timer) timer = window.setTimeout(tick, RESUME_MS);
    if (!run && timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
  }

  function applyMotionPreference() {
    if (toggle) toggle.hidden = reducedMotion.matches;
    if (reducedMotion.matches) {
      sync();
      paint(codeEl, heroFinalFrame(steps));
      if (scroller) scroller.scrollTop = 0;
    } else {
      frames = heroFrames(steps);
      sync();
    }
  }

  if (toggle) {
    toggle.addEventListener('click', () => {
      userPaused = !userPaused;
      toggle.setAttribute('aria-pressed', String(userPaused));
      toggle.textContent = userPaused ? 'Play' : 'Pause';
      sync();
    });
  }

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) onScreen = entry.isIntersecting;
      sync();
    });
    observer.observe(codeEl);
  }

  document.addEventListener('visibilitychange', sync);
  reducedMotion.addEventListener('change', applyMotionPreference);
  applyMotionPreference();
}

/* ------------------------------------------------------------------ */
/* 3. Playground                                                       */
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
    item.append(span('badge-label', String(pool.label ?? pool.id ?? 'Pool')), ' · ', span('badge-status', status));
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
  const fail = () => setText(routeEl, CORE_FAILED_MESSAGE);
  if (!form) return { setEngine() {}, fail };

  const planEl = document.getElementById('pg-plan');
  const budgetEl = document.getElementById('pg-budget');
  const badgesEl = document.getElementById('pg-badges');
  const resetButton = document.getElementById('pg-reset');

  /** @type {{ run: Function } | null} */
  let engine = null;
  let frame = 0;

  /** @type {Map<Element, string>} Last text painted into each terminal. */
  const painted = new Map();

  /**
   * Repaints a terminal only when its text changed.
   * @param {Element|null} codeEl
   * @param {string} text
   */
  function paintIfChanged(codeEl, text) {
    if (!codeEl || painted.get(codeEl) === text) return;
    paint(codeEl, text);
    painted.set(codeEl, text);
  }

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
    paintIfChanged(planEl, result.planText === '' ? NO_PLAN_MESSAGE : toLines(result.planText).join('\n'));
    paintIfChanged(budgetEl, toLines(result.budgetText).join('\n'));
    setText(routeEl, result.routeLine);
    renderBadges(badgesEl, result.pools);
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
/* 4. Waste calculator                                                 */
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

  /**
   * Input element of a named field, or null.
   * @param {string} name
   * @returns {HTMLInputElement|null}
   */
  function inputNamed(name) {
    const control = form.elements.namedItem(name);
    return control instanceof HTMLInputElement ? control : null;
  }

  // Keep the browser's own limits in line with the calculator's.
  DEFAULT_PLANS.forEach((_plan, index) => {
    const monthly = inputNamed(`monthly-${index}`);
    if (!monthly) return;
    monthly.min = '0';
    monthly.max = String(MAX_MONTHLY_USD);
  });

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
  form.addEventListener('input', update);
  form.addEventListener('change', normalizeFields);
  // focusout is the bubbling form of blur.
  form.addEventListener('focusout', normalizeFields);
  update();
}

/* ------------------------------------------------------------------ */
/* 5. Copy buttons                                                     */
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

    button.textContent = copied ? 'Copied' : 'Copy failed';
    button.classList.toggle('is-copied', copied);
    status.textContent = copied ? 'Copied to clipboard' : 'Copy failed. Select the text and copy it by hand.';

    const timer = window.setTimeout(() => {
      button.textContent = label;
      button.classList.remove('is-copied');
      status.textContent = '';
      pending.delete(button);
    }, COPIED_MS);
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
/* 6. Tabs                                                             */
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
/* 7. Demo chapters                                                    */
/* ------------------------------------------------------------------ */

/** Shortest wait between two chapter highlight updates, in ms. */
const CHAPTER_TICK_MIN_MS = 50;

/**
 * Seconds from a data attribute.
 * @param {string|undefined} value
 * @returns {number} 0 when missing, negative or not a number.
 */
function demoSeconds(value) {
  const number = Number.parseFloat(value ?? '');
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/**
 * Index of the chapter that covers `position`.
 * @param {number[]} times Chapter start times in seconds, ascending.
 * @param {number} position Seconds into the media.
 * @returns {number} -1 when no chapter has started yet.
 */
function chapterAt(times, position) {
  let current = -1;
  times.forEach((time, index) => {
    if (time <= position) current = index;
  });
  return current;
}

/**
 * Video demo: chapters act as buttons that seek, and the highlight follows
 * the playback position.
 * @param {HTMLElement[]} items Chapter list items.
 * @param {number[]} times Chapter start times in seconds.
 * @param {(index: number) => void} activate
 * @param {MediaQueryList} reducedMotion
 */
function initDemoVideo(items, times, activate, reducedMotion) {
  const video = document.getElementById('demo-video');
  if (!(video instanceof HTMLVideoElement)) return;

  /** @param {number} index */
  function seek(index) {
    video.currentTime = times[index];
    activate(index);
    if (reducedMotion.matches) return;
    const playing = video.play();
    if (playing) playing.catch(() => {});
  }

  items.forEach((item, index) => {
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.addEventListener('click', () => seek(index));
    item.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      event.preventDefault();
      seek(index);
    });
  });

  video.addEventListener('timeupdate', () => activate(chapterAt(times, video.currentTime)));
  activate(chapterAt(times, video.currentTime));
}

const DEMO_PLAY_LABEL = 'Play the demo';
const DEMO_STOP_LABEL = 'Stop the demo';

/**
 * Animated image demo with a play/stop toggle (#demo-play, always visible).
 *
 * Playing means the image has a src. Stopping parks the src in
 * data-paused-src and removes it, so the frame shows the play button;
 * playing again restores it and the animation starts from its first frame.
 * Under reduced motion the demo starts stopped.
 *
 * The chapter highlight is driven by playback: its clock (re)starts when
 * the image loads or its src is restored, and stops when the demo is
 * stopped or the page is hidden.
 * @param {HTMLElement} media
 * @param {number[]} times Chapter start times in seconds.
 * @param {(index: number) => void} activate
 * @param {MediaQueryList} reducedMotion
 */
function initDemoImage(media, times, activate, reducedMotion) {
  const img = document.getElementById('demo-img');
  const playButton = document.getElementById('demo-play');
  if (!(img instanceof HTMLImageElement)) return;

  const loopSeconds = demoSeconds(media.dataset.demoLoop) || CHAPTER_CYCLE_MS / 1000;
  let timer = 0;
  let loopStart = 0;
  /** Clock position (ms) kept while the page is hidden; -1 when not held. */
  let heldMs = -1;

  const isPlaying = () => img.hasAttribute('src');

  function clearTimer() {
    if (timer) window.clearTimeout(timer);
    timer = 0;
  }

  /** Stops the chapter clock and clears the highlight. */
  function stopClock() {
    clearTimer();
    heldMs = -1;
    activate(-1);
  }

  /** Highlights the current chapter and waits for the next boundary. */
  function tick() {
    const position = ((performance.now() - loopStart) / 1000) % loopSeconds;
    activate(chapterAt(times, position));
    const next = times.find((time) => time > position && time < loopSeconds) ?? loopSeconds;
    timer = window.setTimeout(tick, Math.max(CHAPTER_TICK_MIN_MS, (next - position) * 1000));
  }

  /**
   * (Re)starts the chapter clock; it only runs while the demo plays and
   * the page is visible.
   * @param {number} [fromMs] Position in the loop to start from.
   */
  function startClock(fromMs = 0) {
    clearTimer();
    heldMs = -1;
    if (times.length === 0 || !isPlaying()) {
      activate(-1);
      return;
    }
    if (document.hidden) {
      heldMs = fromMs;
      return;
    }
    loopStart = performance.now() - fromMs;
    tick();
  }

  /** Stops the clock while the page is hidden, resumes it afterwards. */
  function onVisibilityChange() {
    if (document.hidden) {
      if (!timer) return;
      const position = performance.now() - loopStart;
      clearTimer();
      heldMs = position;
    } else if (heldMs >= 0) {
      startClock(heldMs);
    }
  }

  /** Reflects the playing state on the toggle button. */
  function syncButton() {
    if (!playButton) return;
    const playing = isPlaying();
    const label = playing ? DEMO_STOP_LABEL : DEMO_PLAY_LABEL;
    playButton.hidden = false;
    playButton.setAttribute('aria-pressed', String(playing));
    playButton.setAttribute('aria-label', label);
    // Only replace the content of a text-only button (keep icon markup).
    if (playButton.childElementCount === 0) setText(playButton, label);
  }

  /** Stops the animation by parking the image source. */
  function stop() {
    const src = img.getAttribute('src');
    if (src) img.dataset.pausedSrc = src;
    img.removeAttribute('src');
    stopClock();
    syncButton();
  }

  /** Restores the image source; the animation starts from its first frame. */
  function play() {
    if (!isPlaying()) {
      const src = img.dataset.pausedSrc || media.dataset.demoSrc;
      if (src) img.setAttribute('src', src);
    }
    delete img.dataset.pausedSrc;
    syncButton();
    // An already complete image is playing now; otherwise 'load' starts the clock.
    if (isPlaying() && img.complete && img.naturalWidth !== 0) startClock();
  }

  if (playButton) {
    playButton.addEventListener('click', () => {
      if (isPlaying()) stop();
      else play();
    });
  }
  // A (re)loaded image starts its animation over, so realign the clock.
  img.addEventListener('load', () => startClock());
  img.addEventListener('error', () => stopClock());
  document.addEventListener('visibilitychange', onVisibilityChange);
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches && playButton && isPlaying()) stop();
  });

  // Without the button there would be no way to start a stopped demo.
  if (reducedMotion.matches && playButton) stop();
  else play();
}

/**
 * Wires the demo media and the chapter list next to it.
 *
 * SWAP POINT: the media is described on #demo-media in index.html by
 * data-demo-src, data-demo-kind ("gif" or "video") and data-demo-loop (loop
 * length in seconds). With "gif" the frame holds <img id="demo-img"> and
 * the chapters only highlight, in step with the loop. With "video" the
 * frame holds <video id="demo-video"> and the chapters also seek.
 * @param {MediaQueryList} reducedMotion
 */
function initDemoChapters(reducedMotion) {
  const media = document.getElementById('demo-media');
  if (!media) return;

  const list = document.getElementById('demo-chapters');
  /** @type {HTMLElement[]} */
  const items = list ? Array.from(list.querySelectorAll('li[data-t]')) : [];
  const times = items.map((item) => demoSeconds(item.dataset.t));
  const isVideo = media.dataset.demoKind === 'video';
  let activeIndex = -2;

  /** @param {number} index Chapter to highlight; -1 for none. */
  function activate(index) {
    if (index === activeIndex) return;
    activeIndex = index;
    items.forEach((item, position) => {
      const active = position === index;
      item.classList.toggle('is-active', active);
      if (isVideo && active) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
  }

  if (isVideo) initDemoVideo(items, times, activate, reducedMotion);
  else initDemoImage(media, times, activate, reducedMotion);
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

/**
 * Wires the page. Everything that does not need the pgs core starts first;
 * the playground and the hero animation join once the core has loaded.
 * @returns {Promise<void>}
 */
async function start() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  initCopyButtons();
  initTabs();
  initDemoChapters(reducedMotion);
  initWaste();
  const playground = initPlayground();

  try {
    const engine = createEngine(await loadCore());
    playground.setEngine(engine);
    initHero(engine, reducedMotion);
  } catch {
    // The static sample output in the markup stays in place.
    playground.fail();
    const toggle = document.getElementById('hero-toggle');
    if (toggle) toggle.hidden = true;
  }
}

if (typeof document !== 'undefined') {
  start().catch(() => {});
}
