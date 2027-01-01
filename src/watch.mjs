/**
 * `pgs watch`: the live budget panel. This module builds one frame as plain
 * lines (raw ANSI SGR only, no cursor codes); the watch loop draws them.
 * Every quota figure is labelled "used" or "left", every line fits the given
 * width, and nothing is printed that the budget table would not also show.
 */
import { UsageError } from './args.mjs';
import { describeExpiry, fmtAmount, isCurrency, roundPercent } from './format.mjs';
import { DEFAULT_THRESHOLDS, balanceOf, deriveStatus, formatCountdown, isNum, meterTone, toMs, windowShort } from './model.mjs';
import { wrap } from './render.mjs';
import { safeDeep, safeText } from './safe-text.mjs';

export const DEFAULT_INTERVAL_S = 60;
export const MIN_INTERVAL_S = 5;
export const MAX_INTERVAL_S = 3600;

const DASH = '—';
const ESC = '\u001b';
const RESET = `${ESC}[0m`;
const ANSI = new RegExp(`(${ESC}\\[[0-9;]*m)`, 'g');
/** Standard 16-color codes only, so the user's terminal theme applies. */
const SGR = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, cyan: 96 };
const BADGE = { CALM: ['green'], WARM: ['yellow'], TIGHT: ['red'], EXHAUSTED: ['red', 'bold'], EXPIRING: ['cyan', 'bold'], UNKNOWN: ['dim'] };

/**
 * "30" / "30s" / "2m" -> whole seconds; undefined -> the default.
 * @param {string|number} [value]
 * @returns {number}
 */
export function parseInterval(value) {
  if (value === undefined) return DEFAULT_INTERVAL_S;
  const match = /^(\d{1,6})(s|m)?$/.exec(String(value).trim());
  const seconds = match ? Number(match[1]) * (match[2] === 'm' ? 60 : 1) : NaN;
  if (!(seconds >= MIN_INTERVAL_S && seconds <= MAX_INTERVAL_S)) {
    throw new UsageError('--interval must be between 5s and 3600s (e.g. 30, 30s, 2m)', 'watch');
  }
  return seconds;
}

const painter = (on) => (text, ...names) => (on && text ? `${ESC}[${names.map((n) => SGR[n]).join(';')}m${text}${RESET}` : text);
export const safe = (value) => String(safeText(String(value ?? ''))).replace(/\s+/g, ' ').trim();
const visibleLength = (line) => [...line.replace(ANSI, '')].length;

/** Pad to `width`, or cut with an ellipsis. */
function fit(text, width) {
  const chars = [...String(text ?? '')];
  return chars.length > width ? `${chars.slice(0, width - 1).join('')}…` : chars.join('').padEnd(width);
}

/** Cut a (possibly colored) line to `width` visible characters; an open color is always reset. */
export function clip(line, width) {
  if (visibleLength(line) <= width) return line;
  let room = width - 1;
  let out = '';
  let open = false;
  for (const [i, part] of line.split(ANSI).entries()) {
    if (i % 2) {
      out += part;
      open = part !== RESET;
      continue;
    }
    const chars = [...part];
    if (chars.length > room) {
      out += `${chars.slice(0, room).join('')}…`;
      break;
    }
    out += part;
    room -= chars.length;
  }
  return open ? out + RESET : out;
}

/** Join parts with " · ", starting a new line whenever the next part would not fit. */
function pack(parts, width) {
  const lines = [];
  for (const part of parts) {
    const joined = lines.length ? `${lines.at(-1)} · ${part}` : part;
    if (lines.length && visibleLength(joined) <= width) lines[lines.length - 1] = joined;
    else lines.push(part);
  }
  return lines;
}

/** Local wall-clock time with seconds: "14:53:07". */
function clockSeconds(at) {
  const ms = toMs(at);
  if (ms === undefined) return undefined;
  const date = new Date(ms);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** "5h" / "7d" for windows, the unit for countable balances ("credits"), else "balance". */
function meterTag(meter) {
  const unitTag = meter.unit && !isCurrency(meter.unit) && meter.unit.length <= 7;
  return String(windowShort(meter.window) ?? (unitTag ? meter.unit : /^balance/.test(meter.id) ? 'balance' : meter.id) ?? '');
}

function emptyMessage(pool) {
  const probe = pool.probe ?? {};
  if (probe.skipped) return pool.note ? `${probe.skipped} — ${pool.note}` : probe.skipped;
  return probe.ok ? (pool.note ?? 'no usage data') : `probe failed: ${probe.error ?? 'unknown error'}`;
}

/** Index of the most-used meter; without percentages, the first one reporting a balance. */
function hottestIndex(meters) {
  let best = -1;
  meters.forEach((meter, j) => {
    if (isNum(meter.usedPercent) && !(meters[best]?.usedPercent >= meter.usedPercent)) best = j;
  });
  return best >= 0 ? best : Math.max(0, meters.findIndex((meter) => isNum(meter.remaining)));
}

/** "74% used" and "26% left" (or "$80.00 left"); undefined where nothing was reported. */
function figures(meter, unit, bare) {
  const p = meter.usedPercent;
  const used = isNum(p) ? `${roundPercent(p, 0)}%` : fmtAmount(meter.used, unit, { bare });
  const left = isNum(meter.remaining) ? fmtAmount(meter.remaining, unit, { bare })
    : isNum(p) ? `${Math.max(0, 100 - roundPercent(p, 0))}%` : undefined;
  return { used: used && `${used} used`, left: left && `${left} left` };
}

/** Keep the route and refresh state visible. A pool's meters belong together. */
function fitHeight(header, rows, footer, failure, height) {
  const full = [...header, '', ...rows.flat(), '', ...footer, ...failure];
  if (!Number.isInteger(height) || height < 1 || full.length <= height) return full;

  const [route, ...notes] = footer;
  if (height === 1) return [route];
  const room = height - 1 - failure.length;
  const head = header.slice(0, room);
  // Reserve one line for the hidden count before fitting optional notes.
  const details = notes.slice(0, Math.max(0, room - head.length - 1));
  let available = room - head.length - details.length;
  const body = [];
  for (const [i, pool] of rows.entries()) {
    const remaining = rows.length - i;
    if (pool.length > available || (pool.length === available && remaining > 1)) {
      if (available) body.push(`+${remaining} more`);
      break;
    }
    body.push(...pool);
    available -= pool.length;
  }
  return [...head, ...body, route, ...details, ...failure];
}

/**
 * One frame of the watch panel as lines (no trailing newline, no cursor codes).
 * Raw pools drive every computation; the masked view supplies display text.
 * Decision free text is masked and goes through safeText; the chosen pool's
 * label comes from the masked view whenever the pool is on screen.
 * @param {{ pools?: import('./model.mjs').Pool[], decision?: object|null, now?: Date|number|string,
 *   width?: number, height?: number, color?: boolean, demo?: boolean, mask?: (value: any) => any, thresholds?: object, allowPayg?: boolean,
 *   intervalS?: number, fetchedAt?: Date|number|string, changes?: object[], error?: string, noDataYet?: boolean }} [options]
 * @returns {string[]}
 */
export function renderWatchFrame({ pools = [], decision, now = Date.now(), width = 80, height, color = false, demo = false, mask = (value) => value, thresholds, allowPayg = false, intervalS = DEFAULT_INTERVAL_S, fetchedAt, changes = [], error, noDataYet = false } = {}) {
  const view = safeDeep(mask(pools));
  const paint = painter(color);
  const pad = (text, size, ...tones) => paint(text, ...tones) + ' '.repeat(Math.max(0, size - [...text].length));
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const w = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 80;
  const compact = w < 60;
  const roomy = w >= 80;
  let barW = w >= 100 ? 20 : roomy ? 12 : 8;
  const sep = compact || roomy ? '  ' : ' ';
  // Long amounts ("CN¥150.00 left") widen the column for every row, so the status column stays aligned.
  const leftLengths = compact ? [] : pools.flatMap((pool, i) => (pool.meters ?? []).map((meter, j) => {
    const shownMeter = view[i]?.meters?.[j] ?? meter;
    return [...(figures(meter, shownMeter.unit, meterTag(shownMeter) === shownMeter.unit).left ?? DASH)].length;
  }));
  const leftW = Math.max(roomy ? 11 : 9, ...leftLengths);
  const showBadge = w >= 100;
  const tagW = Math.min(7, Math.max(2, ...view.flatMap((p) => (p?.meters ?? []).map((m) => meterTag(m).length))));
  const fixedSansBar = sep.length * 3 + tagW + leftW + 25 + (showBadge ? sep.length + 9 : 0);
  const longest = Math.min(19, Math.max(4, ...view.map((p) => [...String(p?.label ?? '')].length)));
  // If the label column would clip the longest label, hand it the missing cells from the bar (never below 6).
  const missing = compact ? 0 : longest - (w - fixedSansBar - barW);
  if (missing > 0) barW = Math.max(6, barW - missing);
  const fixed = fixedSansBar + barW;
  const labelW = compact ? Math.max(6, Math.min(longest, w - 28)) : Math.max(8, Math.min(longest, w - fixed));
  const statuses = pools.map((pool) => deriveStatus(pool, { thresholds: t, now }));

  const title = paint('pgs watch', 'cyan', 'bold');
  const keys = [paint('r refresh', 'dim'), paint('q quit', 'dim')];
  // Put the keys first when the title would push them onto a hidden header row.
  const head = visibleLength([title, ...keys].join(' · ')) <= w ? [title, ...keys] : [...keys, title];
  head.push(`refreshed ${clockSeconds(fetchedAt) ?? DASH}`, `every ${safe(intervalS)}s`);
  if (demo) head.push('demo data');
  const rows = [];
  if (pools.length === 0) rows.push([paint('no pools', 'dim')]);

  pools.forEach((pool, i) => {
    const lines = [];
    rows.push(lines);
    const shown = view[i] ?? {};
    const meters = pool.meters ?? [];
    const label = fit(shown.label, labelW);
    const expiry = describeExpiry(pool, now)?.replace(/^(expires in \S+).*$/, '$1');
    if (meters.length === 0) {
      lines.push(`${label}${sep}${paint(emptyMessage(shown), 'dim')}`);
      return;
    }
    const picks = compact ? [hottestIndex(meters)] : meters.map((_, j) => j);
    picks.forEach((j, row) => {
      const meter = meters[j];
      const shownMeter = shown.meters?.[j] ?? meter;
      const tag = meterTag(shownMeter);
      const { used, left } = figures(meter, shownMeter.unit, !compact && tag === shownMeter.unit);
      const reset = formatCountdown(meter.resetsAt, now, { compact });
      const when = reset ? (reset === 'now' ? 'reset due' : compact ? reset : `resets ${reset}`) : (row === 0 && expiry) || '';
      if (compact) {
        lines.push([label, used, left ?? DASH, paint(when, 'dim')].filter(Boolean).join(sep).trimEnd());
        return;
      }
      const p = meter.usedPercent;
      let gauge = (used ?? '').padEnd(barW + 10);
      if (isNum(p)) {
        const cells = p >= 100 ? barW : Math.min(barW - 1, Math.round((Math.max(0, p) / 100) * barW));
        const tone = meterTone(meter, t);
        gauge = `${paint('█'.repeat(cells), tone)}${paint('░'.repeat(barW - cells), 'dim')} ${used.padStart(9)}`;
      }
      const badge = showBadge && row === 0 ? paint(statuses[i], ...BADGE[statuses[i]]) : '';
      const cells = [row === 0 ? label : fit('', labelW), `${paint(fit(tag, tagW), 'dim')} ${gauge}`, pad(left ?? DASH, leftW), pad(when, 14, 'dim'), badge];
      lines.push(cells.join(sep).trimEnd());
    });
  });

  const lines = [];
  const chosen = decision?.chosen;
  if (chosen) {
    const at = pools.findIndex((pool) => pool.id === chosen.poolId);
    const label = view[at]?.label ?? safe(mask(String(chosen.label ?? '')));
    const status = safe(chosen.status ?? statuses[at] ?? 'UNKNOWN');
    lines.push(`Route  ${safe(decision.type ?? 'code')} → ${paint(label, 'cyan', 'bold')} (${paint(status, ...(BADGE[status] ?? ['dim']))})`);
  } else {
    lines.push(`Route  ${paint('no eligible pool', 'red', 'bold')}`);
    if (decision?.recommendation) lines.push(...wrap(safe(mask(String(decision.recommendation))), Math.max(w, 20), '       '));
  }

  // Credit about to lapse: every expiring pool is listed, except the ones the router may not use.
  const expiring = pools
    .map((pool, i) => ({ pool, shown: view[i] ?? {} }))
    .filter(({ pool }, i) => !pool.reserve && (allowPayg || pool.kind !== 'payg') && statuses[i] === 'EXPIRING');
  const soonest = expiring.reduce((best, item) => (toMs(best?.pool.expiresAt) <= toMs(item.pool.expiresAt) ? best : item), undefined);
  for (const item of expiring) {
    const { pool, shown } = item;
    const balance = balanceOf(pool);
    const unit = shown.meters?.[(pool.meters ?? []).findIndex((meter) => meter.remaining === balance)]?.unit;
    const amount = fmtAmount(balance, unit);
    const facts = [amount && `${amount} left`, describeExpiry(pool, now)].filter(Boolean).join(', ');
    lines.push(paint(`! ${item === soonest ? 'burn first: ' : ''}${shown.label ?? ''}: ${facts}`, 'yellow'));
  }
  pools.forEach((pool, i) => {
    if (view[i]?.offPlan) lines.push(...wrap(`${view[i].label}: ${view[i].offPlan}`, Math.max(w, 20), '! ', '  ').map((line) => paint(line, 'yellow')));
    if (pool.source === 'reported' && view[i]?.note) lines.push(...wrap(`${view[i].label}: ${view[i].note}`, Math.max(w, 20), '! ', '  ').map((line) => paint(line, 'dim')));
  });
  for (const change of changes.toReversed()) {
    lines.push(`${clockSeconds(change.at) ?? DASH}  ${safe(mask(change.label))}: ${safe(change.text)}`);
  }
  const failure = [];
  if (noDataYet && error) failure.push(`! refresh failed: ${safe(error)} (no data yet)`);
  else if (error) failure.push(paint(`! refresh failed: ${safe(error)} (showing last data)`, 'red'));

  return fitHeight(pack(head, w), rows, lines, failure, height).map((line) => clip(line, w));
}
