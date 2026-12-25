/**
 * Earlier quota readings, kept so that a pace can be worked out (pace.mjs).
 *
 * One small file in the private cache folder. It holds pool and meter ids,
 * percentages, reset times and when they were read: no account, no task, no
 * balance. A window's readings go when it resets. `history: false` turns it off.
 */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { durationToMs, isNum, toMs } from './model.mjs';
import { addSample, paceOf } from './pace.mjs';
import { cacheFile, readPrivateJson, writePrivateJson } from './statusline.mjs';

const MAX_SAMPLES = 50;
const MAX_METERS = 50;
/** "pool/meter", as our own ids look. */
const KEY = /^[\w.:-]{1,64}\/[\w.:-]{1,64}$/;
/** Our own file stays far below this; a larger one is not ours. */
const MAX_BYTES = 256 * 1024;
/** No quota window is longer than this. */
const MAX_WINDOW_MS = durationToMs('P13M');

/** One file per set of sign-in folders, since each can hold its own account. */
export function historyFile({ env = {}, home = homedir(), cwd = process.cwd() } = {}) {
  const folders = [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.GH_CONFIG_DIR, env.XDG_CONFIG_HOME];
  return cacheFile({ env, home, key: JSON.stringify([home, ...folders.map((folder) => (folder ? resolve(cwd, folder) : ''))]), name: 'history' });
}

/** Stored readings by "pool/meter"; whatever does not look like ours is dropped. */
function readSamples(file, nowMs) {
  let data = null;
  try {
    if (statSync(file).size <= MAX_BYTES) data = readPrivateJson(file);
  } catch { /* no file yet, or not readable */ }
  const entries = data?.v === 1 && data.meters && typeof data.meters === 'object' ? Object.entries(data.meters) : [];
  const valid = (s) => Array.isArray(s) && s.length === 3 && s.every(isNum)
    && s[0] <= nowMs && s[1] >= 0 && s[1] <= 100 && s[2] > s[0] && s[2] - s[0] <= MAX_WINDOW_MS;
  return new Map(entries.filter(([key, list]) => KEY.test(key) && Array.isArray(list)).slice(-MAX_METERS).map(([key, list]) =>
    [key, list.filter(valid).slice(-MAX_SAMPLES).map(([at, used, reset]) => ({ at, used, reset }))]));
}

/**
 * Add `pace` to every meter it can be worked out for, and store this reading.
 * Only pools read from a provider count. Never throws: without a usable cache
 * folder there is still the average since the window started. There is no lock;
 * of two runs that finish at the same moment, one reading is lost.
 * @param {string} file
 * @param {import('./model.mjs').Pool[]} pools
 * @returns {import('./model.mjs').Pool[]} New pools; the input is not changed.
 */
export function trackPace(file, pools, now) {
  const nowMs = toMs(now);
  const samples = readSamples(file, nowMs);
  const tracked = pools.map((pool) => {
    if (!pool.probe?.ok || !['live', 'reported'].includes(pool.source)) return pool;
    const meters = pool.meters.map((meter) => {
      const readAt = toMs(meter.readAt ?? pool.checkedAt) ?? nowMs; // reported numbers are older than now
      const key = `${pool.id}/${meter.id}`;
      const known = samples.get(key) ?? [];
      const pace = paceOf(meter, known, readAt);
      samples.set(key, addSample(known, meter, readAt));
      return pace ? { ...meter, pace } : meter;
    });
    return { ...pool, meters };
  });
  const live = [...samples].filter(([, list]) => list.length > 0 && list.at(-1).reset > nowMs);
  try {
    writePrivateJson(file, { v: 1, meters: Object.fromEntries(live.map(([key, list]) => [key, list.map((s) => [s.at, s.used, s.reset])])) });
  } catch { /* the budget still works without it */ }
  return tracked;
}
