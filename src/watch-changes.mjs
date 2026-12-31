/** Compare successful fetches, never the countdown redraws between them. */
import { fmtPercent } from './format.mjs';
import { deriveStatus, isNum, toMs, windowShort } from './model.mjs';

function reset(old, meter, end) {
  if (!old || old.window !== meter.window || !isNum(old.usedPercent) || !isNum(meter.usedPercent)) return false;
  if (old.usedPercent > 0 && meter.usedPercent === 0) return true;
  // The next poll may already include some usage in the new window.
  const due = toMs(old.resetsAt);
  return due <= end && end < toMs(meter.resetsAt);
}

// A missing meter (or just one missing figure) can change the highest usage
// or balance. In that case we can't infer a change in the pool's badge.
function comparable(before, after) {
  return before.size === after.length && after.every((meter) => {
    const old = before.get(meter.id);
    return old && old.window === meter.window && isNum(old.usedPercent) === isNum(meter.usedPercent)
      && isNum(old.remaining) === isNum(meter.remaining);
  });
}

// A reported fallback can arrive after a fresher live reading. Compare the
// effective timestamps of matching meters, not just when the fetch finished.
function olderReading(before, after, oldAt, at) {
  if (!after.length) return at < oldAt;
  return after.some((meter) => {
    const old = before.get(meter.id);
    return old && (toMs(meter.readAt) ?? at) < (toMs(old.readAt) ?? oldAt);
  });
}

/** Return the changes to announce and the readings to compare next time. */
export function compareWatch(previous, current, { previousAt = 0, now = previousAt, thresholds } = {}) {
  const start = toMs(previousAt) ?? 0;
  const end = toMs(now) ?? start;
  const prior = new Map(previous.map((pool) => [pool.id, pool]));
  const changes = [];
  const baseline = [];
  for (const pool of current) {
    const old = prior.get(pool.id);
    const oldAt = toMs(old?.checkedAt) ?? start;
    const at = toMs(pool.checkedAt) ?? end;
    const to = deriveStatus(pool, { now: at, thresholds });
    // One provider can fail while the others return fresh readings.
    if (pool.probe?.skipped || to === 'UNKNOWN') {
      if (old) baseline.push(old);
      continue;
    }
    const before = new Map((old?.meters ?? []).map((meter) => [meter.id, meter]));
    if (old && olderReading(before, pool.meters ?? [], oldAt, at)) {
      baseline.push(old);
      continue;
    }
    baseline.push(pool);
    if (!old || old.probe?.skipped) continue;
    const from = deriveStatus(old, { now: oldAt, thresholds });
    if (from === 'UNKNOWN') continue;

    const label = pool.label;
    for (const meter of pool.meters ?? []) {
      const tag = windowShort(meter.window);
      if (tag && reset(before.get(meter.id), meter, toMs(meter.readAt) ?? at)) {
        changes.push({ label, text: `${tag} window reset (now ${fmtPercent(meter.usedPercent)} used)` });
      }
    }
    if (from !== to && comparable(before, pool.meters ?? [])) changes.push({ label, text: `${from} → ${to}` });
  }
  return { changes, baseline };
}
