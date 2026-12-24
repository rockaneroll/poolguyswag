/**
 * `pgs statusline`: one compact line for Claude Code's statusLine command hook.
 *
 * The hook has to return in well under 100 ms, so it never waits on a live
 * probe. It serves a short-lived cache and, when that cache is stale, starts a
 * detached background child that refreshes it (stale-while-revalidate).
 *
 * Privacy: the line (and so the cache) holds only labels, percentages, amounts
 * and times. Nothing else from a pool is ever rendered or stored. The plan
 * limits Claude Code passes to the hook are kept by claude-limits.mjs.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fmtAmount, roundPercent } from './format.mjs';
import { DEFAULT_THRESHOLDS, balanceOf, deriveStatus, formatCountdown, isNum, meterTone, windowShort } from './model.mjs';
import { safeDeep, safeText } from './safe-text.mjs';

export const TTL_MS = 30_000;
export const LOCK_MS = 60_000;
export const FUTURE_SKEW_MS = 5_000;
export const MAX_WIDTH = 100;
export const PLACEHOLDER = 'pgs · checking pools…';

const RESET = '\x1b[0m';
const SGR = /\x1b\[[0-9;]*m/g;
const SGR_AT = /\x1b\[[0-9;]*m/y;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const paint = (on, code, text) => (on ? `\x1b[${code}m${text}${RESET}` : text);

/** Cache path for one `key`, under XDG_CACHE_HOME or ~/.cache. */
export function cacheFile({ env = {}, home = homedir(), key = '', name = 'statusline' } = {}) {
  const xdg = env.XDG_CACHE_HOME;
  const base = typeof xdg === 'string' && isAbsolute(xdg) ? xdg : join(home, '.cache');
  const hash = createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
  return join(base, 'poolguyswag', `${name}-${hash}.json`);
}

/** Cut to `width` visible characters; SGR sequences are kept and do not count. */
function clip(text, width, color) {
  if ([...text.replace(SGR, '')].length <= width) return text;
  let out = '';
  let seen = 0;
  for (let i = 0; i < text.length && seen < width - 1;) {
    SGR_AT.lastIndex = i;
    const piece = SGR_AT.exec(text)?.[0];
    const next = piece ?? String.fromCodePoint(text.codePointAt(i));
    if (!piece) seen += 1;
    out += next;
    i += next.length;
  }
  return `${out}…${color ? RESET : ''}`;
}

/** "pgs → Claude API credits · Opus weekly 7d 80% used / 20% left · 3d6h" (one line, no newline). */
export function renderStatusline({ pools = [], decision, now = Date.now(), thresholds, mask = (v) => v, color = false } = {}) {
  const limits = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const source = Array.isArray(pools) ? pools : [];
  const masked = safeDeep(mask(source));
  const list = Array.isArray(masked) ? masked : [];
  const parts = [];
  const chosen = decision?.chosen;
  let pool;
  let chosenIndex = -1;
  if (chosen) {
    chosenIndex = source.findIndex((p) => p?.id === chosen.poolId);
    pool = chosenIndex >= 0 ? source[chosenIndex] : undefined;
    const label = (chosenIndex >= 0 ? list[chosenIndex]?.label : undefined) ?? chosen.label ?? 'pool';
    parts.push(`pgs → ${paint(color, '96;1', safeText(String(label)))}`);
  } else {
    parts.push(`pgs → no pool free${decision?.waitUntil ? ` until ${safeText(String(decision.waitUntil))}` : ''}`);
  }
  let tightest;
  for (let i = 0; i < source.length; i += 1) {
    const candidate = source[i];
    if (!candidate || candidate.reserve === true) continue;
    const meters = Array.isArray(candidate.meters) ? candidate.meters : [];
    const maskedMeters = Array.isArray(list[i]?.meters) ? list[i].meters : [];
    for (let j = 0; j < meters.length; j += 1) {
      const meter = meters[j];
      if (isNum(meter?.usedPercent) && (!tightest || meter.usedPercent > tightest.meter.usedPercent)) {
        tightest = { meter, ownerLabel: list[i]?.label, shown: maskedMeters[j] };
      }
    }
  }
  if (tightest) {
    const { meter, ownerLabel, shown } = tightest;
    const used = roundPercent(Math.min(Math.max(meter.usedPercent, 0), 100), 0);
    const tone = { red: 31, yellow: 33, green: 32 }[meterTone(meter, limits)];
    const name = safeText(String(ownerLabel ?? 'pool'));
    const tag = safeText(String(windowShort(shown?.window) ?? shown?.unit ?? 'balance'));
    parts.push(`${name} ${tag} ${paint(color, tone, `${used}% used`)} / ${100 - used}% left`);
    const countdown = formatCountdown(meter.resetsAt, now, { compact: true });
    if (countdown) parts.push(countdown);
  }
  if (pool && deriveStatus(pool, { thresholds: limits, now }) === 'EXPIRING') {
    const balance = balanceOf(pool);
    const meterIndex = (Array.isArray(pool.meters) ? pool.meters : []).findIndex((m) => m?.remaining === balance);
    const maskedMeters = list[chosenIndex]?.meters;
    const unit = meterIndex >= 0 && Array.isArray(maskedMeters) ? maskedMeters[meterIndex]?.unit : undefined;
    const left = formatCountdown(pool.expiresAt, now, { compact: true });
    parts.push([fmtAmount(balance, unit), 'expires', left].filter(Boolean).join(' '));
  }
  return clip(parts.join(paint(color, 2, ' · ')), MAX_WIDTH, color);
}

/** The hook's JSON payload from stdin, or null (TTY, timeout, oversize, not an object). Never throws. */
export async function readStdinJson(stdin, { timeoutMs = 100, maxBytes = 65_536 } = {}) {
  if (!stdin || stdin.isTTY === true) return null;
  try {
    const text = await new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let oversize = false;
      let timer;
      const finish = () => {
        clearTimeout(timer);
        stdin.off('data', onData);
        stdin.off('end', finish);
        stdin.off('error', finish);
        try { stdin.pause?.(); } catch { /* already closed */ }
        resolve(oversize ? null : Buffer.concat(chunks).toString('utf8'));
      };
      const onData = (chunk) => {
        let buffer = null;
        try { buffer = Buffer.from(chunk); } catch { buffer = null; }
        if (buffer === null || size + buffer.length > maxBytes) {
          // Oversize (or unreadable) input is rejected outright; never parse a truncated payload.
          oversize = true;
          finish();
          return;
        }
        chunks.push(buffer);
        size += buffer.length;
      };
      timer = setTimeout(finish, timeoutMs);
      stdin.on('data', onData);
      stdin.on('end', finish);
      stdin.on('error', finish);
    });
    if (text === null) return null;
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Parsed content of a file in our private cache folder, or null. Links and foreign folders are refused. */
export function readPrivateJson(file) {
  if (!cacheReadable(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The cached line, or null when the file is missing, malformed or not what we wrote. */
export function readCache(file) {
  const data = readPrivateJson(file);
  const ok = (text, strip) => typeof text === 'string' && text.length <= 1000
    && !CONTROL.test(strip ? text.replace(SGR, '') : text);
  if (data?.v !== 1 || !Number.isFinite(data.at) || !ok(data.line, false) || !ok(data.colored, true)) return null;
  return { at: data.at, line: data.line, colored: data.colored };
}
function cacheReadable(file) {
  let stat;
  try {
    stat = lstatSync(dirname(file));
  } catch {
    return false;
  }
  const foreign = typeof process.getuid === 'function' && stat.uid !== process.getuid();
  if (stat.isSymbolicLink() || !stat.isDirectory() || foreign) return false;
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Create the cache dir and keep it private (0700; POSIX only, Windows has no mode bits).
 * Throws when the path is a symbolic link, not a directory, or owned by another user;
 * permissions are never changed on such a path.
 */
function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  const foreign = typeof process.getuid === 'function' && stat.uid !== process.getuid();
  if (stat.isSymbolicLink() || !stat.isDirectory() || foreign) {
    throw new Error('cache folder is not a private directory');
  }
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
}

/** Lock file content (the owner's token), or null when it cannot be read. */
function readLock(lock) {
  try {
    return readFileSync(lock, 'utf8');
  } catch {
    return null;
  }
}

/** Atomic private write (exclusive temp file + rename). */
export function writePrivateJson(file, data) {
  ensureDir(dirname(file));
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean up */ }
    throw error;
  }
}

/** Only the rendered line and its timestamp are stored. */
export const writeCache = (file, { at, line, colored }) => writePrivateJson(file, { v: 1, at, line, colored });

/**
 * Take the refresh lock. Returns the owner token, or null when another refresh
 * holds a lock younger than LOCK_MS (or the lock cannot be taken).
 */
export function claimRefresh(file, now) {
  const lock = `${file}.lock`;
  try {
    ensureDir(dirname(file));
    let stat = null;
    try { stat = statSync(lock); } catch { /* no lock yet */ }
    if (stat) {
      if (now - stat.mtimeMs < LOCK_MS) return null;
      const seen = readLock(lock);
      if (seen !== null && readLock(lock) === seen) rmSync(lock, { force: true });
    }
    const token = randomBytes(9).toString('hex');
    const fd = openSync(lock, 'wx', 0o600);
    try {
      writeSync(fd, token);
    } catch (error) {
      try { rmSync(lock, { force: true }); } catch { /* best effort */ }
      throw error;
    } finally {
      closeSync(fd);
    }
    return token;
  } catch {
    return null;
  }
}

/** True when the lock exists and belongs to `token`. */
export function holdsRefresh(file, token) {
  return typeof token === 'string' && token !== '' && readLock(`${file}.lock`) === token;
}

/** Remove the lock, but only when it still belongs to `token`. */
export function releaseRefresh(file, token) {
  if (!holdsRefresh(file, token)) return;
  try { rmSync(`${file}.lock`, { force: true }); } catch { /* best effort */ }
}

/**
 * serve: print the cache (or the placeholder) and maybe spawn a refresh.
 * refresh: recompute and store while still owning the lock `token` (run by the
 * detached child). demo: compute and print.
 * @returns {Promise<number>} exit code, always 0
 */
export async function runStatusline({ mode = 'serve', file, now = () => new Date(), ttlMs = TTL_MS, color = false, compute, write, spawnRefresh, token }) {
  if (mode === 'demo') {
    const result = await compute();
    write(color ? result.colored : result.line);
    return 0;
  }
  if (mode === 'refresh') {
    try {
      const result = await compute();
      if (holdsRefresh(file, token)) {
        writeCache(file, { at: now().getTime(), line: result.line, colored: result.colored });
      }
    } finally {
      releaseRefresh(file, token);
    }
    return 0;
  }
  const nowMs = now().getTime();
  const cache = readCache(file);
  const age = cache ? nowMs - cache.at : NaN;
  const fresh = age >= 0 && age < ttlMs;
  write(cache ? (color ? cache.colored : cache.line) : PLACEHOLDER);
  const claimedToken = fresh ? null : claimRefresh(file, nowMs);
  if (claimedToken) {
    const latest = readCache(file);
    const latestAge = latest ? now().getTime() - latest.at : NaN;
    if (latestAge >= -FUTURE_SKEW_MS && latestAge < ttlMs) {
      releaseRefresh(file, claimedToken);
    } else {
      try {
        await Promise.resolve(spawnRefresh(claimedToken));
      } catch {
        releaseRefresh(file, claimedToken);
      }
    }
  }
  return 0;
}
