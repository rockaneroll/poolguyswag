/**
 * How fast a quota window is being used. Pure: samples in, numbers out.
 *
 * A percentage alone does not say whether it was used in the last 5 minutes or
 * over 4 hours. With an earlier reading of the same window we can tell; without
 * one, the average since the window started is the best there is. Every span
 * below is a share of the window, so a 5-hour and a weekly limit work alike.
 */
import { durationToMs, formatCountdown, formatDuration, isNum, toIso, toMs } from './model.mjs';
import { fmtPercent, meterName, roundPercent } from './format.mjs';

const MINUTE_MS = 60_000;
/** Reset times of one window may move by a few seconds between readings. */
const SAME_WINDOW_MS = 5 * MINUTE_MS;
/** "Recent" is the last fifth of the window's length: 1h of 5h, 34h of 7d. */
const RECENT = 1 / 5;
/** Readings closer together than this are too noisy to compare (5m of 5h, 2.8h of 7d). */
const STEP = 1 / 60;
/** ... unless this many points went in between: no rounding explains that. */
const JUMP = 10;
/** An average since the start needs at least this much of the window behind it; a STEP is enough after a JUMP. */
const MIN_ELAPSED = 1 / 10;
/** plan warns only when a window would be full within this time. */
const SOON_MS = 5 * 60 * MINUTE_MS;

/**
 * When the window that ends at `reset` started. A monthly quota starts on the
 * same day of an earlier month, so its length is 28 to 31 days, not always 30.
 */
function startOf(window, reset) {
  const months = Number(/^P(\d+)M$/.exec(window)?.[1] ?? 0);
  if (!months) return reset - (durationToMs(window) ?? 0);
  const start = new Date(reset);
  const day = start.getUTCDate();
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  return start.setUTCDate(Math.min(day, lastDay));
}

/** The numbers a pace needs, or null: a window of known length that is still running. */
function windowOf(meter, nowMs) {
  const reset = toMs(meter?.resetsAt);
  const span = reset - startOf(meter?.window, reset);
  const used = meter?.usedPercent;
  return isNum(used) && used >= 0 && span > 0 && reset > nowMs ? { span, reset, used } : null;
}

/** Earlier readings of the same window, since usage last dropped: a new allowance starts a new count. */
function sameWindow(samples, { span, reset, used }, nowMs) {
  const own = samples.filter((s) => Math.abs(s.reset - reset) <= SAME_WINDOW_MS && s.at <= nowMs && s.at > nowMs - span);
  return own.slice(own.findLastIndex((s, i) => s.used > (own[i + 1]?.used ?? used)) + 1);
}

/**
 * @typedef {object} Sample  { at, used, reset }: when it was read (ms), percent used, reset instant (ms).
 *
 * @typedef {object} Pace
 * @property {'recent'|'window'} basis  Compared with an earlier reading, or averaged since the window started.
 * @property {number} minutes           The time that `gained` covers.
 * @property {number} gained            Percentage points used in that time.
 * @property {string} [fullAt]          When the window would be full at this pace; only if that is before its reset.
 */

/**
 * @param {import('./model.mjs').Meter} meter
 * @param {Sample[]} samples  Oldest first.
 * @returns {Pace|undefined}  Undefined when there is not enough to go on, or the window is empty or full.
 */
export function paceOf(meter, samples, now) {
  const nowMs = toMs(now);
  const win = windowOf(meter, nowMs);
  if (!win || win.used <= 0 || win.used >= 100) return undefined;
  const { span, reset, used } = win;
  const step = Math.max(span * STEP, SAME_WINDOW_MS);
  const old = sameWindow(samples, win, nowMs).filter((s) => nowMs - s.at >= (used - s.used >= JUMP ? MINUTE_MS : step));
  const base = old.find((s) => nowMs - s.at <= span * RECENT) ?? old.at(-1);
  const sinceStart = nowMs - (reset - span);
  if (!base && sinceStart < (used >= JUMP ? step : span * MIN_ELAPSED)) return undefined;
  const ms = base ? nowMs - base.at : sinceStart;
  const gained = base ? used - base.used : used;
  const fullAt = gained > 0 ? nowMs + ((100 - used) / gained) * ms : Infinity;
  return {
    basis: base ? 'recent' : 'window',
    minutes: Math.round(ms / MINUTE_MS),
    gained: roundPercent(gained), // a small gain stays above 0
    ...(fullAt < reset ? { fullAt: toIso(fullAt) } : {}),
  };
}

/** `samples` plus this reading, without what is no longer needed (about 15 stay per window). */
export function addSample(samples, meter, now) {
  const nowMs = toMs(now);
  const win = windowOf(meter, nowMs);
  if (!win) return [];
  const { span, reset, used } = win;
  const kept = sameWindow(samples, win, nowMs);
  const step = Math.max(span * STEP, SAME_WINDOW_MS);
  // The newest reading is always kept, or a later drop could go unseen. It replaces one that came right after another.
  if (kept.length > 1 && kept.at(-1).at - kept.at(-2).at < step) kept.pop();
  kept.push({ at: nowMs, used: Math.min(100, used), reset });
  const firstRecent = kept.findIndex((s) => nowMs - s.at <= span * RECENT);
  return kept.slice(Math.max(0, firstRecent === -1 ? kept.length - 1 : firstRecent - 1));
}

/**
 * "5h window: +45% in the last 12m; at this pace it is full in 8m, before it resets in 1h12m"
 * Numbers read a while ago say so: "+45% in 12m, read 3h ago; at that pace ..."
 * @param {string} [checkedAt]  Of the pool; a meter with its own `readAt` goes by that.
 */
export function describePace(meter, now, checkedAt = now) {
  const { pace, readAt = checkedAt } = meter;
  if (!pace) return undefined;
  const span = formatDuration(pace.minutes * MINUTE_MS, { compact: true });
  const age = toMs(now) - toMs(readAt);
  const old = age >= SAME_WINDOW_MS;
  const within = pace.basis === 'window' ? `in the ${old ? 'first ' : ''}${span}${old ? '' : ' since it started'}` : `in ${old ? '' : 'the last '}${span}`;
  const used = pace.gained > 0 ? `${pace.basis === 'window' ? '' : '+'}${fmtPercent(pace.gained)}` : 'no change';
  const spent = `${used} ${within}${old ? `, read ${formatDuration(age, { compact: true })} ago` : ''}`;
  const at = `; at ${old ? 'that' : 'this'} pace it`;
  const left = (target) => formatCountdown(target, now, { compact: true });
  const full = pace.fullAt && left(pace.fullAt);
  const outlook = full ? `${at} is full ${full === 'now' ? 'by now' : `in ${full}`}, before it resets in ${left(meter.resetsAt)}`
    : pace.gained > 0 ? `${at} lasts until it resets` : '';
  return `${meterName(meter)}: ${spent}${outlook}`;
}

/** The meters of a pool that would be full soon, as phrases. */
export const paceWarnings = (pool, now) => (pool.meters ?? [])
  .filter((meter) => meter.pace?.fullAt && toMs(meter.pace.fullAt) - toMs(now) <= SOON_MS)
  .map((meter) => describePace(meter, now, pool.checkedAt));
