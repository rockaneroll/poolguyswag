/**
 * Terminal rendering: the budget table and the plan view. Every line fits in
 * 80 columns. ANSI color is used only when `color` is true (see colorEnabled).
 */
import { DEFAULT_THRESHOLDS, balanceOf, deriveStatus, formatCountdown, isNum, isShortWindow, lastReset, meterTone, toMs, windowShort } from './model.mjs';
import { describeExpiry, fitAmount, fmtAmount, fmtClock, isCurrency, roundPercent } from './format.mjs';
import { describePace } from './pace.mjs';
import { NAME } from './version.mjs';
import { disclose } from './disclose.mjs';
import { safeDeep } from './safe-text.mjs';
import { SETUP_LINES, needsSetup } from './setup.mjs';

export const WIDTH = 80;
const BAR = 8;
const DASH = '—';
const SGR = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, magenta: 35, cyan: 36 };
const BADGE = { CALM: ['green'], WARM: ['yellow'], TIGHT: ['magenta'], EXHAUSTED: ['red', 'bold'], EXPIRING: ['cyan', 'bold'], UNKNOWN: ['dim'] };

/** Color only on a real terminal, and never with --no-color or NO_COLOR. */
export function colorEnabled({ stream, env = {}, noColor = false } = {}) {
  return !noColor && !env.NO_COLOR && env.TERM !== 'dumb' && stream?.isTTY === true;
}

const painter = (on) => (text, ...names) => (on && text ? `\u001b[${names.map((n) => SGR[n]).join(';')}m${text}\u001b[0m` : text);

/** Pad to `width`, or cut with an ellipsis. */
function fit(text, width) {
  const chars = [...String(text)];
  return chars.length > width ? `${chars.slice(0, width - 1).join('')}…` : String(text).padEnd(width);
}

/** Word-wrap to `width`; `first` prefixes line one, `rest` the following lines. */
export function wrap(text, width = WIDTH, first = '', rest = first) {
  const lines = [];
  let prefix = first;
  let body = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (body && prefix.length + body.length + 1 + word.length > width) {
      lines.push(prefix + body);
      prefix = rest;
      body = word;
    } else body = body ? `${body} ${word}` : word;
  }
  return [...lines, prefix + body];
}

/**
 * "5h" / "7d" for windows, the unit for countable balances ("credits"), else
 * "balance". An `only` meter has no other window to be told from: its unit wins.
 */
function meterTag(meter, only) {
  const unitTag = meter.unit && !isCurrency(meter.unit) && meter.unit.length <= 7;
  return (only && unitTag ? meter.unit : windowShort(meter.window)) ?? (unitTag ? meter.unit : /^balance/.test(meter.id) ? 'balance' : meter.id);
}

function emptyMessage(pool) {
  const probe = pool.probe ?? {};
  if (probe.skipped) return pool.note ? `${probe.skipped} — ${pool.note}` : probe.skipped;
  return probe.ok ? (pool.note ?? 'no usage data') : `probe failed: ${probe.error ?? 'unknown error'}`;
}

/** Choose a quota hint only when no spendable balance is about to expire. */
function quotaTip(candidates, thresholds, now, filtered) {
  const tight = candidates.find((pool) => pool.status === 'TIGHT');
  if (tight) {
    const hot = tight.meters.filter((meter) => meterTone(meter, thresholds) === 'red');
    // A low balance can also make a pool tight without a hot window.
    const limiting = hot.length ? hot : tight.meters.filter((meter) => isNum(meter.remaining));
    const wait = formatCountdown(lastReset(limiting, now), now);
    return `${tight.label} is tight${wait ? ` and resets in ${wait}` : ''}`;
  }
  if (!candidates.length || candidates.some((pool) => pool.status !== 'EXHAUSTED')) {
    return `Next: ${NAME} plan "<task>" picks the pool for you`;
  }
  const resets = candidates.map(({ label, meters }) => {
    const full = meters.filter((meter) => isNum(meter.usedPercent) && meter.usedPercent >= 100);
    return { label, readyAt: lastReset(full, now) };
  });
  const next = resets.reduce((a, b) => (a.readyAt ?? Infinity) <= (b.readyAt ?? Infinity) ? a : b);
  const wait = formatCountdown(next.readyAt, now);
  if (filtered) return `${next.label} is exhausted. ${wait ? `Room in ${wait}` : 'No reset time'}`;
  return wait ? `All usable pools exhausted. ${next.label} has room in ${wait}`
    : `All usable pools exhausted. No reset time for ${next.label}`;
}

/**
 * The budget table: POOL | METER | USED | LEFT | RESETS/EXPIRES | STATUS.
 * Percentages sit under their USED / LEFT headers; unknown values show "—".
 * @param {import('./model.mjs').Pool[]} pools
 * @param {{ thresholds?: object, filtered?: boolean, allowPayg?: boolean, now?: Date|number|string, color?: boolean, demo?: boolean, mask?: (value: any) => any }} [options]
 * @returns {string}
 */
export function renderBudget(pools = [], { thresholds, filtered = false, allowPayg = false, now = Date.now(), color = false, demo = false, mask = (value) => value } = {}) {
  // Raw pools drive every computation; the masked view supplies display text only.
  const view = safeDeep(mask(pools));
  const paint = painter(color);
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const head = [paint(NAME, 'bold'), `${pools.length} pool${pools.length === 1 ? '' : 's'}`, `checked ${fmtClock(now, now)}`];
  if (demo) head.push('demo data');
  const lines = [head.join(' · '), '', paint(`${fit('POOL', 19)}  ${fit('METER', 7)} ${fit('USED', 13)}  ${fit('LEFT', 9)}  ${fit('RESETS/EXPIRES', 14)}  STATUS`, 'dim')];
  const candidates = [];
  let burn;
  let burnView;

  pools.forEach((pool, i) => {
    const shown = view[i];
    const status = deriveStatus(pool, { thresholds: t, now });
    const badge = paint(status, ...BADGE[status]);
    const expiry = describeExpiry(pool, now)?.replace(/^(expires in \S+).*$/, '$1');
    const meters = pool.meters ?? [];
    const locked = pool.reserve || (pool.kind === 'payg' && !allowPayg);
    if (!locked && pool.canRun?.length && !pool.probe?.skipped && pool.state !== 'unavailable') {
      candidates.push({ status, label: fit(shown.label, 19).trimEnd(), meters });
    }
    if (status === 'EXPIRING' && !locked && !(toMs(burn?.expiresAt) <= toMs(pool.expiresAt))) {
      burn = pool;
      burnView = shown;
    }
    if (meters.length === 0) lines.push(`${fit(shown.label, 19)}  ${paint(fit(emptyMessage(shown), 48), 'dim')}  ${badge}`);
    meters.forEach((meter, j) => {
      const shownMeter = shown.meters?.[j] ?? meter;
      const p = meter.usedPercent;
      const tag = meterTag(shownMeter, meters.length === 1);
      let used = fit(isNum(meter.used) ? fmtAmount(meter.used, shownMeter.unit) : DASH, BAR + 5);
      if (isNum(p)) {
        const cells = p >= 100 ? BAR : Math.min(BAR - 1, Math.round((Math.max(0, p) / 100) * BAR));
        const hot = p >= t.tight || (isShortWindow(meter) && p >= t.shortWindowBlockHeavy);
        const tone = p >= 100 ? 'red' : hot ? 'magenta' : p >= t.warm ? 'yellow' : 'green';
        used = `${paint('█'.repeat(cells), tone)}${paint('░'.repeat(BAR - cells), 'dim')} ${`${roundPercent(p, 0)}%`.padStart(4)}`;
      }
      const left = isNum(meter.remaining)
        ? fitAmount(meter.remaining, shownMeter.unit, 9, { bare: tag === shownMeter.unit })
        : isNum(p) ? `${Math.max(0, 100 - roundPercent(p, 0))}%` : DASH;
      const reset = formatCountdown(meter.resetsAt, now);
      const when = reset ? (reset === 'now' ? 'due now' : `in ${reset}`)
        : shownMeter.resetsRaw ?? (isShortWindow(meter) && p === 0 ? 'not started' : (j === 0 && expiry) || DASH);
      const label = fit(j === 0 ? shown.label : '', 19);
      lines.push(`${label}  ${paint(fit(tag, 7), 'dim')} ${used}  ${fit(left, 9)}  ${fit(when, 14)}  ${j === 0 ? badge : ''}`.trimEnd());
    });
  });

  pools.forEach((pool, i) => {
    const probe = pool.probe ?? {};
    const shown = view[i];
    if (!probe.ok && !probe.skipped) lines.push(...wrap(`${shown.label}: probe failed — ${shown.probe?.error ?? 'unknown error'}`, WIDTH, '! ', '  '));
    if (shown.offPlan) lines.push(...wrap(`${shown.label}: ${shown.offPlan}`, WIDTH, '! ', '  '));
    if (pool.source === 'reported' && shown.note) lines.push(...wrap(`${shown.label}: ${shown.note}`, WIDTH, '! ', '  '));
  });
  const paces = pools.flatMap((pool, i) => (pool.meters ?? []).filter((meter) => meter.pace).map((meter) => `${fit(view[i].label, 40).trimEnd()}, ${describePace(meter, now, pool.checkedAt)}`));
  if (paces.length > 0) lines.push('', paint('PACE', 'dim'), ...paces.flatMap((text) => wrap(text, WIDTH, '', '  ')));
  const unitIndex = burn?.meters?.findIndex((meter) => meter.remaining === balanceOf(burn));
  const unit = burnView?.meters?.[unitIndex]?.unit;
  const tip = burn
    ? `Burn first: ${burnView.label} — ${fmtAmount(balanceOf(burn), unit)} left, ${describeExpiry(burn, now)}`
    : quotaTip(candidates, t, now, filtered);
  const tail = needsSetup(pools) ? SETUP_LINES : [fit(tip, WIDTH).trimEnd()];
  return `${[...lines, '', ...tail].join('\n')}\n`;
}

/**
 * A plan() decision as text: the choice, the exact command, the reasons,
 * the fallback chain, what was skipped and any warnings.
 * @param {ReturnType<typeof import('./router.mjs').plan>} decision
 * @param {{ color?: boolean, demo?: boolean, showTask?: boolean, mask?: (value: any) => any }} [options]
 * @returns {string}
 */
export function renderPlan(decision, { color = false, demo = false, showTask = false, mask = (value) => value } = {}) {
  decision = safeDeep(mask(disclose(decision, { showTask, mask })));
  const paint = painter(color);
  const { chosen } = decision;
  const head = [paint(`${NAME} plan`, 'bold'), decision.type, decision.heavy ? `${decision.complexity} (heavy)` : decision.complexity];
  if (demo) head.push('demo data');
  const lines = [head.join(' · '), '', ...(decision.task === undefined ? [`Task  ${decision.taskLength} chars (text not shown; use --show-task)`] : wrap(decision.task, WIDTH, 'Task  ', '      '))];
  if (chosen) {
    lines.push(`Use   ${paint(chosen.label, 'bold')} (${chosen.poolId}) · ${paint(chosen.status, ...BADGE[chosen.status])}`);
    lines.push(`Run   ${decision.command ?? (typeof decision.commandName === 'string' ? `${decision.commandName} (arguments not shown; use --show-task)` : null) ?? '— no command template —'}`); // never wrapped: must stay copy-pasteable
  } else {
    lines.push(`Use   ${paint('no eligible pool', 'red', 'bold')}`, ...wrap(decision.recommendation, WIDTH, 'Next  ', '      '));
  }
  const section = (title, items, bullet, tone) => {
    if (items.length === 0) return;
    lines.push('', paint(title, 'dim'));
    items.forEach((item, i) => {
      const first = `  ${bullet === '#' ? `${i + 1}.` : bullet} `;
      const wrapped = wrap(item, WIDTH, first, ' '.repeat(first.length)); // hanging indent under the text
      lines.push(...wrapped.map((text) => (tone ? paint(text, tone) : text)));
    });
  };
  section('Why', decision.reasons, '•');
  section('Fallbacks, in order', decision.fallbackChain.map((f) => `${f.label} (${f.poolId}) · ${f.status}: ${f.why}`), '#');
  section('Skipped', decision.skipped.map((s) => `${s.label} (${s.poolId}): ${s.why}`), '-');
  section('Warnings', decision.warnings, '!', 'yellow');
  return `${lines.join('\n')}\n`;
}
