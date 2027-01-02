/**
 * Human-readable fragments built from pool numbers: percentages, amounts,
 * clock times and one-line meter summaries such as
 * "5h window 74% used, resets in 1h12m". The router (reasons) and the
 * renderer (table cells) share them, so a number is always phrased one way.
 *
 * A percentage is never shown bare: callers label it "used" or "left".
 * Nothing here invents a value: an absent number formats to `undefined`.
 */
import { formatCountdown, isNum, toMs, windowShort } from './model.mjs';

/** Fixed locale, so output does not change with the machine's settings. */
const LOCALE = 'en-US';
const plainNumber = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });
const currencyFormats = new Map();

/** ACP units: three uppercase letters are an ISO 4217 currency code. */
export const isCurrency = (unit) => typeof unit === 'string' && /^[A-Z]{3}$/.test(unit);

/**
 * Round a percentage for display without crossing a boundary that matters:
 * 99.97 stays below 100 (not exhausted) and 0.02 stays above 0 (not untouched).
 */
export function roundPercent(value, digits = 1) {
  if (!isNum(value)) return undefined;
  const factor = 10 ** digits;
  let rounded = Math.round(value * factor) / factor;
  if (value < 100 && rounded >= 100) rounded = (100 * factor - 1) / factor;
  if (value > 0 && rounded <= 0) rounded = 1 / factor;
  return rounded;
}

/** 74 -> "74%", 12.34 -> "12.3%". The caller adds "used" or "left". */
export function fmtPercent(value, digits = 1) {
  const rounded = roundPercent(value, digits);
  return rounded === undefined ? undefined : `${rounded}%`;
}

/**
 * An amount in its unit, the way the ACP draft asks clients to show it:
 * a currency as money ("$80.00", "CN¥150.00"), another unit as a number
 * followed by the unit ("120 credits", "1 reset"), no unit as a plain number.
 * `bare: true` leaves a non-currency unit out (the caller shows it elsewhere).
 */
export function fmtAmount(value, unit, { bare = false } = {}) {
  if (!isNum(value)) return undefined;
  if (isCurrency(unit)) {
    try {
      if (!currencyFormats.has(unit)) {
        currencyFormats.set(unit, new Intl.NumberFormat(LOCALE, { style: 'currency', currency: unit }));
      }
      return currencyFormats.get(unit).format(value);
    } catch {
      // Not a code Intl accepts: fall through to "<number> <unit>".
    }
  }
  const number = plainNumber.format(value);
  if (bare || typeof unit !== 'string' || unit === '') return number;
  return `${number} ${value === 1 ? unit.replace(/s$/, '') : unit}`;
}

/** From the most exact to the shortest. Rounded down: a shortened balance never looks larger than it is. */
const SHORTER = [{}, { maximumFractionDigits: 0 }, { notation: 'compact', maximumFractionDigits: 1 }, { notation: 'compact', maximumFractionDigits: 0 }];

/**
 * fmtAmount() for a narrow column. What does not fit in `width` loses its unit,
 * then its decimals ("$12,345"), then becomes compact ("$1.2M"), and last loses
 * a long currency name; digits are never cut off.
 */
export function fitAmount(value, unit, width, { bare = false } = {}) {
  const fits = (text) => [...text].length <= width;
  const full = fmtAmount(value, unit, { bare });
  if (fits(full)) return full;
  const print = (options) => new Intl.NumberFormat(LOCALE, { ...options, roundingMode: 'floor' }).format(value);
  const currency = isCurrency(unit) ? { style: 'currency', currency: unit } : { maximumFractionDigits: 2 };
  const shorter = [...SHORTER.map((digits) => print({ ...currency, ...digits })), print(SHORTER.at(-1))];
  return shorter.find(fits) ?? shorter.at(-1);
}

/** "5h window" for a windowed meter; otherwise its label or id in lowercase. */
export function meterName(meter) {
  const short = windowShort(meter?.window);
  return short ? `${short} window` : String(meter?.label ?? meter?.id ?? 'meter').toLowerCase();
}

/**
 * One meter as a phrase that cites its live numbers:
 *   "5h window 74% used, resets in 1h12m"   "$80.00 left"   "120 credits left"
 * Returns undefined when the meter reports nothing we can cite.
 */
export function describeMeter(meter, now = Date.now()) {
  const parts = [];
  const hasBalance = isNum(meter?.remaining);
  if (isNum(meter?.usedPercent) && (meter.window || !hasBalance)) {
    parts.push(`${meterName(meter)} ${fmtPercent(meter.usedPercent)} used`);
  }
  if (hasBalance) parts.push(`${fmtAmount(meter.remaining, meter.unit)} left`);
  if (parts.length === 0) return undefined;
  const countdown = formatCountdown(meter.resetsAt, now, { compact: true });
  if (countdown) parts.push(countdown === 'now' ? 'reset due' : `resets in ${countdown}`);
  return parts.join(', ');
}

/** "expires in 13d" / "expired", or undefined when the pool has no hard expiry. */
export function describeExpiry(pool, now = Date.now()) {
  const left = formatCountdown(pool?.expiresAt, now);
  if (left === undefined) return undefined;
  return left === 'now' ? 'expired' : `expires in ${left}`;
}

/** Every meter of a pool, plus its expiry: "5h window 12% used, resets in 3h40m · 7d window 20% used". */
export function describePool(pool, now = Date.now()) {
  const parts = (pool?.meters ?? []).map((meter) => describeMeter(meter, now));
  parts.push(describeExpiry(pool, now));
  return parts.filter(Boolean).join(' · ') || 'no usage data';
}

/**
 * An instant as wall-clock time: "14:53" when it falls on the same day as
 * `now`, otherwise "Dec 14, 07:00". Uses the machine's zone unless one is given.
 */
export function fmtClock(target, now = Date.now(), timeZone) {
  const targetMs = toMs(target);
  if (targetMs === undefined) return undefined;
  const day = new Intl.DateTimeFormat(LOCALE, { timeZone, month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat(LOCALE, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const sameDay = day.format(targetMs) === day.format(toMs(now) ?? Date.now());
  return sameDay ? time.format(targetMs) : `${day.format(targetMs)}, ${time.format(targetMs)}`;
}
