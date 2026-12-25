/**
 * Claude plan limits as reported to `pgs statusline`.
 *
 * Claude Code passes `rate_limits` on stdin to its status line command:
 * `five_hour` and `seven_day`, each with `used_percentage` (0-100) and
 * `resets_at` (Unix seconds). Both are optional. They are kept in the private
 * cache folder so the Claude probe has numbers when `/usage` prints none.
 *
 * Only those numbers and the time they were reported are stored.
 */
import { isNum, toIso, toMs, unixSecondsToIso } from './model.mjs';
import { cacheFile, readPrivateJson, writePrivateJson } from './statusline.mjs';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const WINDOWS_MS = Object.freeze({ five_hour: 5 * HOUR_MS, seven_day: 7 * 24 * HOUR_MS });
/** Allowance for clock differences, and for reset times that move by a few seconds. */
const SKEW_MS = 5 * MINUTE_MS;
/** Older numbers are ignored: usage may have moved on, or the sign-in changed. */
const MAX_AGE_MS = 5 * HOUR_MS;

/** One file per Claude Code config folder, since each can hold its own sign-in. */
export const limitsFile = ({ env = {}, home } = {}) => cacheFile({ env, home, key: env.CLAUDE_CONFIG_DIR ?? '', name: 'claude-limits' });

/** The usable windows in `limits`; anything missing, invalid or already reset is left out. */
function validWindows(limits, nowMs) {
  const out = {};
  for (const [name, spanMs] of Object.entries(WINDOWS_MS)) {
    const { used_percentage: used, resets_at: resetsAt } = limits?.[name] ?? {};
    if (!isNum(used) || used < 0 || used > 100 || !isNum(resetsAt)) continue;
    const leftMs = resetsAt * 1000 - nowMs;
    if (leftMs > 0 && leftMs <= spanMs + SKEW_MS) out[name] = { used_percentage: used, resets_at: resetsAt };
  }
  return out;
}

/** Stored windows that have not reset yet, each with its `at`. */
function storedWindows(file, nowMs) {
  const data = readPrivateJson(file);
  if (data?.v !== 1) return {};
  const windows = validWindows(data, nowMs);
  for (const name of Object.keys(windows)) {
    const { at } = data[name];
    if (isNum(at) && at <= nowMs + SKEW_MS) windows[name].at = at;
    else delete windows[name];
  }
  return windows;
}

/**
 * Store the limits found in a status line payload. Never throws.
 * Several sessions report here and an idle one repeats old numbers, so within
 * one window the higher usage is kept, even when it is too old to be shown.
 * There is no lock: two writes at the same moment can lose the higher number
 * until the busy session reports again.
 */
export function saveClaudeLimits(file, payload, nowMs) {
  const incoming = validWindows(payload?.rate_limits, nowMs);
  if (Object.keys(incoming).length === 0) return;
  const windows = storedWindows(file, nowMs);
  for (const [name, next] of Object.entries(incoming)) {
    const known = windows[name];
    const sameWindow = known && Math.abs(known.resets_at - next.resets_at) * 1000 <= SKEW_MS;
    if (!sameWindow || next.used_percentage >= known.used_percentage) windows[name] = { ...next, at: nowMs };
  }
  try {
    writePrivateJson(file, { v: 1, ...windows });
  } catch { /* the status line still works without them */ }
}

/**
 * @returns {{ at: number, session?: object, week?: object }|null} Entries as
 *   buildClaudePools() takes them; `at` is when the oldest one was reported, and
 *   a newer one has its own `readAt`.
 */
export function readClaudeLimits(file, now) {
  const nowMs = toMs(now);
  const recent = Object.entries(storedWindows(file, nowMs)).filter(([, window]) => nowMs - window.at <= MAX_AGE_MS);
  const { five_hour: session, seven_day: week } = Object.fromEntries(recent);
  if (!session && !week) return null;
  const at = Math.min(session?.at ?? Infinity, week?.at ?? Infinity);
  const entry = (window) => ({
    usedPercent: window.used_percentage,
    resetsAt: unixSecondsToIso(window.resets_at),
    ...(window.at > at ? { readAt: toIso(window.at) } : {}),
  });
  return {
    at,
    ...(session ? { session: entry(session) } : {}),
    ...(week ? { week: entry(week) } : {}),
  };
}
