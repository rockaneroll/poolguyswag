/**
 * Manual pools: allowances the tool cannot probe, declared in the config file.
 * The classic case is a monthly grant of API credits that expires unused:
 *
 *   { "id": "claude-api", "label": "Claude API credits", "provider": "claude",
 *     "kind": "credits", "balance": 80, "granted": 100, "unit": "USD",
 *     "expiresAt": "2027-01-31T00:00:00Z" }
 *
 * Every number comes from the user. Nothing is estimated: `usedPercent` is
 * computed only when both `balance` and `granted` are given.
 */
import { toFiniteNumber, toIso, toMs } from '../model.mjs';
import { monthlyPeriod, monthlyTime } from '../monthly.mjs';
import { DEFAULT_CAN_RUN, makePool } from './common.mjs';

// Highest usedPercent reported while any balance remains: 100 means exhausted.
const MAX_USED_PERCENT_WITH_BALANCE = 99.99;

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * One config entry -> Pool (source "config"). The entry is assumed valid
 * (see config-validate.mjs).
 * While the balance is above 0, `usedPercent` never rounds up to 100.
 * @param {object} entry
 * @param {Date|number|string} [now]
 * @returns {import('../model.mjs').Pool}
 */
export function manualPool(entry, now = new Date()) {
  const provider = entry.provider ?? 'manual';
  const kind = entry.kind ?? 'credits';
  const def = {
    id: entry.id,
    label: entry.label ?? entry.id,
    provider,
    kind,
    reserve: kind === 'reserve',
    canRun: entry.canRun ?? DEFAULT_CAN_RUN[provider] ?? [],
    url: entry.url,
  };

  let balance = toFiniteNumber(entry.balance);
  let expiresAt = toIso(entry.expiresAt);
  if (entry.renews === 'monthly') {
    const anchor = new Date(monthlyTime(entry.expiresAt));
    const current = toMs(now) ?? Date.now();
    const [start, end] = monthlyPeriod(anchor, current);
    expiresAt = toIso(end);
    const reading = monthlyTime(entry.balanceAsOf);
    if (current < start || reading === undefined || reading < start || reading >= end) balance = undefined;
  }
  const granted = toFiniteNumber(entry.granted);
  const meter = { id: 'balance', label: 'Balance' };
  if (balance !== undefined && granted !== undefined && granted > 0) {
    const used = round2(Math.max(0, ((granted - balance) / granted) * 100));
    meter.usedPercent = balance > 0 ? Math.min(used, MAX_USED_PERCENT_WITH_BALANCE) : used;
  }
  if (granted !== undefined) meter.limit = granted;
  if (balance !== undefined) meter.remaining = balance;
  if (entry.unit) meter.unit = entry.unit;
  const hasNumbers = balance !== undefined || granted !== undefined;

  return makePool(def, {
    now,
    source: 'config',
    meters: hasNumbers ? [meter] : [],
    expiresAt,
    complexTasks: entry.complexTasks,
    command: entry.command,
    note: entry.note,
  });
}

/** All manual pools of a config, in file order. */
export function manualPools(config, now = new Date()) {
  return (config?.pools ?? []).map((entry) => manualPool(entry, now));
}
