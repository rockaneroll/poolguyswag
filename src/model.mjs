/**
 * Core data model for poolguyswag.
 *
 * Every probe (Claude Code, Codex, DeepSeek, manual config) normalizes what it
 * learned into `Pool` objects made of `Meter`s. The renderer, the router and
 * the ACP mapper only ever read this shape, plus the pure helpers below
 * (status badges, ISO 8601 durations, countdowns).
 *
 * Golden rule: never invent a value. A number the provider did not report
 * stays `undefined`; it is rendered as "—" and omitted from JSON.
 */

export const PROVIDERS = Object.freeze(['claude', 'codex', 'deepseek', 'openrouter', 'copilot', 'gemini', 'cursor', 'manual']);
export const KINDS = Object.freeze(['subscription', 'credits', 'payg', 'reserve']);
export const SOURCES = Object.freeze(['live', 'reported', 'config', 'demo']);
export const TASK_TYPES = Object.freeze(['code', 'review', 'research', 'bulk', 'image']);
export const COMPLEXITIES = Object.freeze(['complex', 'normal']);
export const STATUSES = Object.freeze(['EXHAUSTED', 'EXPIRING', 'TIGHT', 'WARM', 'CALM', 'UNKNOWN']);
export const POOL_STATES = Object.freeze(['available', 'exhausted', 'unavailable']);

/** Reasons a probe did not run. Not errors: the pool is simply shown as such. */
export const SKIPPED = Object.freeze({
  NOT_INSTALLED: 'not installed',
  NOT_CONFIGURED: 'not configured',
});

/** Ids of the pools the built-in probes emit. Manual pools may not reuse them. */
export const BUILTIN_POOL_IDS = Object.freeze({
  CLAUDE_PLAN: 'claude-plan',
  CODEX: 'codex',
  CODEX_CREDITS: 'codex-credits',
  CODEX_RESET_CREDITS: 'codex-reset-credits',
  DEEPSEEK: 'deepseek',
  OPENROUTER: 'openrouter',
  COPILOT: 'copilot',
  GEMINI: 'gemini',
  CURSOR: 'cursor',
});

/** Route placeholder: "credits close to a hard expiry, soonest first" (router rule 5). */
export const ROUTE_EXPIRING = '@expiring';

export const DEFAULT_THRESHOLDS = Object.freeze({
  warm: 50, // usedPercent >= warm  -> WARM
  tight: 85, // usedPercent >= tight -> TIGHT
  shortWindowBlockHeavy: 70, // short window >= this -> TIGHT, and heavy tasks move away
  expiringWithinDays: 14, // expiresAt within this many days (with balance) -> EXPIRING
  minCreditBalance: 2, // credit balances below this are too small to route to
});

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A window this long or shorter is a "short window" (5-hour style limits). */
export const SHORT_WINDOW_MS = 5 * HOUR_MS;

/**
 * @typedef {object} Meter  One measurement of a pool: a window, a balance, a cap.
 * @property {string} id             Stable within its pool: "five_hour", "primary", "balance"…
 * @property {string} [label]        Human label, e.g. "5-hour limit".
 * @property {string} [window]       ISO 8601 duration of the window: "PT5H", "P7D", "P1M".
 * @property {number} [usedPercent]  0–100 (may exceed 100 when the provider says so).
 * @property {number} [used]         Amount used, in `unit`.
 * @property {number} [limit]        Size of the limit, in `unit`.
 * @property {number} [remaining]    Amount left, in `unit` (a balance).
 * @property {string} [unit]         ISO 4217 code ("USD") or a lowercase unit ("credits").
 * @property {string} [resetsAt]     RFC 3339 instant when the window resets.
 * @property {string} [readAt]       When this number was reported, if that differs from the pool's `checkedAt`.
 * @property {import('./pace.mjs').Pace} [pace]  How fast the window is being used (pace.mjs).
 * @property {string} [resetsRaw]    Provider prose we could not turn into `resetsAt`.
 *
 * A short-window meter at 0% with no reset time means the window has not started.
 */

/**
 * @typedef {object} ProbeResult
 * @property {boolean} ok        True when the pool carries data we just read (or config/demo data).
 * @property {string} [error]    Short, sanitized reason when the probe failed.
 * @property {string} [skipped]  One of SKIPPED: the probe never ran. Not an error.
 */

/**
 * @typedef {object} Pool  An allowance that usage counts against.
 * @property {string} id
 * @property {string} label
 * @property {'claude'|'codex'|'deepseek'|'manual'} provider
 * @property {'subscription'|'credits'|'payg'|'reserve'} kind
 * @property {'live'|'reported'|'config'|'demo'} source  "reported" = passed to us earlier, not read now (see `note`).
 * @property {string} checkedAt      ISO instant the data was read.
 * @property {ProbeResult} probe
 * @property {Meter[]} meters
 * @property {string} [expiresAt]    Hard expiry of the whole pool (no rollover).
 * @property {boolean} [reserve]     Emergency reserve (reset credits): never routed to by default.
 * @property {string[]} canRun       Task types it can serve; empty = informational only.
 * @property {boolean} [complexTasks] Strong enough for complex tasks? Absent = not stated.
 * @property {string} [command]      Command template containing "{task}".
 * @property {string} [url]          Where the user can inspect this pool's usage.
 * @property {'available'|'exhausted'|'unavailable'} [state]
 *           Usability as *explicitly reported by the provider*. Never derived; absent = not reported.
 * @property {string} [offPlan]      Why a task given to this plan's CLI would not run on the plan (claude-token.mjs).
 * @property {string} [note]         Short free-text remark (config note, "Unlimited credits"…).
 */

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

export const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

/** Number or decimal string -> finite number; anything else -> undefined (never 0). */
export function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

const MAX_DATE_MS = 8.64e15;

/** Date | epoch ms | date string -> epoch ms, or undefined when not a valid instant. */
export function toMs(value) {
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  return isNum(ms) && Math.abs(ms) <= MAX_DATE_MS ? ms : undefined;
}

/** Date | epoch ms | date string -> RFC 3339 (UTC) string, or undefined. */
export function toIso(value) {
  const ms = toMs(value);
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

/** Unix seconds (number or numeric string) -> RFC 3339. Zero and negatives count as "not reported". */
export function unixSecondsToIso(seconds) {
  const value = toFiniteNumber(seconds);
  return value === undefined || value <= 0 ? undefined : toIso(value * 1000);
}

/** "Sonnet 4.5" -> "sonnet-4-5"; used to build stable pool ids from provider labels. */
export function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Heavy work = a complex task, or any bulk job. */
export const isHeavyTask = (type, complexity) => complexity === 'complex' || type === 'bulk';

// ---------------------------------------------------------------------------
// ISO 8601 durations
// ---------------------------------------------------------------------------

const NUM = '(\\d+(?:\\.\\d+)?)';
const DURATION_RE = new RegExp(
  `^P(?=.)(?:${NUM}Y)?(?:${NUM}M)?(?:${NUM}W)?(?:${NUM}D)?(?:T(?=.)(?:${NUM}H)?(?:${NUM}M)?(?:${NUM}S)?)?$`,
);
// Calendar units are approximated (1 month = 30 days, 1 year = 365 days): good
// enough to compare window lengths, which is all this is used for.
const DURATION_UNIT_MS = [365 * DAY_MS, 30 * DAY_MS, 7 * DAY_MS, DAY_MS, HOUR_MS, MINUTE_MS, 1000];

/** "PT5H" -> 18000000. Returns undefined for anything that is not an ISO 8601 duration. */
export function durationToMs(duration) {
  const match = typeof duration === 'string' ? DURATION_RE.exec(duration) : null;
  if (!match) return undefined;
  return match.slice(1).reduce((sum, part, i) => sum + (part ? Number(part) * DURATION_UNIT_MS[i] : 0), 0);
}

/**
 * Window length in minutes -> ISO 8601 duration in its largest whole unit:
 * 300 -> "PT5H", 10080 -> "P7D", 90 -> "PT90M". Unknown/invalid -> undefined.
 */
export function minutesToDuration(minutes) {
  const value = toFiniteNumber(minutes);
  const whole = value === undefined ? 0 : Math.round(value);
  if (whole <= 0) return undefined;
  if (whole % 1440 === 0) return `P${whole / 1440}D`;
  if (whole % 60 === 0) return `PT${whole / 60}H`;
  return `PT${whole}M`;
}

/** "PT5H" -> "5h", "P7D" -> "7d", "P1M" -> "1mo", "PT90M" -> "90m". */
export function windowShort(window) {
  const ms = durationToMs(window);
  if (ms === undefined) return undefined;
  const months = /^P(\d+)M$/.exec(window);
  if (months) return `${months[1]}mo`;
  const minutes = Math.round(ms / MINUTE_MS);
  if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

const UNIT_WORDS = { mo: 'month', d: 'day', h: 'hour', m: 'minute' };

/** "PT5H" -> "5-hour limit", "P7D" -> "Weekly limit", "P1M" -> "Monthly limit". */
export function windowLabel(window) {
  const short = windowShort(window);
  if (short === undefined) return undefined;
  if (short === '7d') return 'Weekly limit';
  if (short === '1d') return 'Daily limit';
  if (short === '1mo') return 'Monthly limit';
  const [, count, unit] = /^(\d+)(mo|d|h|m)$/.exec(short);
  return `${count}-${UNIT_WORDS[unit]} limit`;
}

/** True for meters whose window is known and no longer than five hours. */
export function isShortWindow(meter) {
  const ms = durationToMs(meter?.window);
  return ms !== undefined && ms <= SHORT_WINDOW_MS;
}

/** Color level of one meter's bar: 'red' (100%, >= tight, or a short window >= shortWindowBlockHeavy), 'yellow' (>= warm), else 'green'. Uses the same thresholds as deriveStatus. */
export function meterTone(meter, thresholds = DEFAULT_THRESHOLDS) {
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const p = meter?.usedPercent;
  if (typeof p !== 'number' || Number.isNaN(p)) return 'green';
  if (p >= 100 || p >= t.tight || (isShortWindow(meter) && p >= t.shortWindowBlockHeavy)) return 'red';
  return p >= t.warm ? 'yellow' : 'green';
}

// ---------------------------------------------------------------------------
// Countdowns
// ---------------------------------------------------------------------------

/**
 * Milliseconds -> the two most significant units, rounded down:
 * "2d 4h", "1h 12m", "45m", "<1m". A zero second unit is dropped ("13d").
 * `compact: true` removes the space ("1h12m") for use inside sentences.
 */
export function formatDuration(ms, { compact = false } = {}) {
  if (!isNum(ms)) return undefined;
  const totalMinutes = Math.floor(Math.max(0, ms) / MINUTE_MS);
  if (totalMinutes < 1) return '<1m';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = days > 0 ? [`${days}d`, hours && `${hours}h`] : hours > 0 ? [`${hours}h`, minutes && `${minutes}m`] : [`${minutes}m`];
  return parts.filter(Boolean).join(compact ? '' : ' ');
}

/**
 * Time left until `target` ("1h 12m"), "now" once it has passed, or
 * undefined when `target` is absent/invalid. Callers add "in"/"expires in".
 */
export function formatCountdown(target, now = Date.now(), options = {}) {
  const targetMs = toMs(target);
  const nowMs = toMs(now);
  if (targetMs === undefined || nowMs === undefined) return undefined;
  return targetMs <= nowMs ? 'now' : formatDuration(targetMs - nowMs, options);
}

/** Only promise a time when every limiting meter reports a future reset. */
export function lastReset(meters, now) {
  const resets = meters.map((meter) => toMs(meter.resetsAt));
  return resets.length && resets.every((ms) => ms > toMs(now)) ? Math.max(...resets) : undefined;
}

// ---------------------------------------------------------------------------
// Pool accessors and status derivation
// ---------------------------------------------------------------------------

const metersOf = (pool) => (Array.isArray(pool?.meters) ? pool.meters : []);

/** Highest usedPercent across the pool's meters, or undefined when none report one. */
export function maxUsedPercent(pool) {
  const values = metersOf(pool).map((m) => m.usedPercent).filter(isNum);
  return values.length ? Math.max(...values) : undefined;
}

/** Highest usedPercent among short-window (<= 5h) meters, or undefined. */
export function shortWindowUsedPercent(pool) {
  const values = metersOf(pool).filter(isShortWindow).map((m) => m.usedPercent).filter(isNum);
  return values.length ? Math.max(...values) : undefined;
}

/** Largest reported balance (`remaining`) in the pool, or undefined when none is reported. */
export function balanceOf(pool) {
  const values = metersOf(pool).map((m) => m.remaining).filter(isNum);
  return values.length ? Math.max(...values) : undefined;
}

/** True when the pool has a hard expiry that has already passed. */
export function isExpired(pool, now = Date.now()) {
  const expiry = toMs(pool?.expiresAt);
  return expiry !== undefined && expiry <= (toMs(now) ?? Date.now());
}

/** True when the pool has a hard expiry still ahead, at most `days` away. */
export function expiresWithin(pool, days, now = Date.now()) {
  const expiry = toMs(pool?.expiresAt);
  const nowMs = toMs(now) ?? Date.now();
  return expiry !== undefined && expiry > nowMs && expiry - nowMs <= days * DAY_MS;
}

/**
 * Badge for one pool. First match wins:
 *
 *   UNKNOWN    probe failed / skipped, provider says unavailable, or no data at all
 *   EXHAUSTED  a meter at >= 100%, every reported balance <= 0, the provider
 *              says exhausted, or the pool's hard expiry has passed
 *   EXPIRING   has balance and expires within `expiringWithinDays`
 *   TIGHT      max usedPercent >= `tight`, or a short window >= `shortWindowBlockHeavy`,
 *              or a credits/payg balance below `minCreditBalance`
 *   WARM       max usedPercent >= `warm`
 *   CALM       otherwise
 *
 * @param {Pool} pool
 * @param {{ thresholds?: Partial<typeof DEFAULT_THRESHOLDS>, now?: Date|number|string }} [options]
 * @returns {'EXHAUSTED'|'EXPIRING'|'TIGHT'|'WARM'|'CALM'|'UNKNOWN'}
 */
export function deriveStatus(pool, options = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  const now = toMs(options.now) ?? Date.now();

  if (!pool?.probe?.ok || pool.state === 'unavailable') return 'UNKNOWN';
  if (pool.state === 'exhausted' || isExpired(pool, now)) return 'EXHAUSTED';

  const maxPercent = maxUsedPercent(pool);
  const balances = metersOf(pool).map((m) => m.remaining).filter(isNum);
  if (maxPercent === undefined && balances.length === 0) {
    // No numbers at all. Only an explicit "available" from the provider
    // (e.g. unlimited credits) lets us call that CALM.
    return pool.state === 'available' ? 'CALM' : 'UNKNOWN';
  }
  if (maxPercent !== undefined && maxPercent >= 100) return 'EXHAUSTED';
  if (balances.length > 0 && balances.every((b) => b <= 0)) return 'EXHAUSTED';

  const balance = balances.length ? Math.max(...balances) : undefined;
  if (balance !== undefined && expiresWithin(pool, t.expiringWithinDays, now)) return 'EXPIRING';

  const shortPercent = shortWindowUsedPercent(pool);
  const spendable = pool.kind === 'credits' || pool.kind === 'payg';
  const lowBalance = spendable && balance !== undefined && balance < t.minCreditBalance;
  if ((maxPercent ?? 0) >= t.tight || (shortPercent ?? 0) >= t.shortWindowBlockHeavy || lowBalance) return 'TIGHT';
  if ((maxPercent ?? 0) >= t.warm) return 'WARM';
  return 'CALM';
}

/** Copy of each pool with its derived `status` badge attached (the `--json` shape). */
export function withStatus(pools, options = {}) {
  return (pools ?? []).map((pool) => ({ ...pool, status: deriveStatus(pool, options) }));
}
