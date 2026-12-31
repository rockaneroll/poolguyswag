import { toIso, toMs } from './model.mjs';

// Accept one ISO calendar date, optionally followed by a time and offset.
// A time without an offset is UTC, regardless of the local time zone.
export function monthlyTime(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d:\d\d)?)?$/i.exec(value);
  if (!match) return undefined;
  const [, day, time, zone] = match;
  // Date.parse can silently move a day such as February 30 into March.
  if (toIso(day)?.slice(0, 10) !== day) return undefined;
  return toMs(time ? `${day}T${time}${zone ?? 'Z'}` : day);
}

// Derive each boundary from the original UTC day and time. February can
// shorten one period without moving a March 31 renewal to March 28.
export function monthlyPeriod(anchor, now) {
  // The configured date ends the first period. Never roll it backwards.
  const month = new Date(Math.max(anchor.getTime(), now));
  const boundary = (offset) => {
    const end = new Date(anchor);
    end.setUTCFullYear(month.getUTCFullYear(), month.getUTCMonth() + offset + 1, 0);
    return end.setUTCDate(Math.min(anchor.getUTCDate(), end.getUTCDate()));
  };
  const thisMonth = boundary(0);
  return now < thisMonth ? [boundary(-1), thisMonth] : [thisMonth, boundary(1)];
}
