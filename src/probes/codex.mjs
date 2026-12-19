/**
 * Codex probe.
 *
 * Starts `codex app-server` and speaks newline-delimited JSON-RPC over stdio:
 *
 *   -> {"id":1,"method":"initialize","params":{"clientInfo":{...}}}
 *   <- {"id":1,"result":{...}}
 *   -> {"method":"initialized"}
 *   -> {"id":2,"method":"account/rateLimits/read"}
 *   <- {"id":2,"result":{ rateLimits, rateLimitsByLimitId?, rateLimitResetCredits? }}
 *
 * then stops the process. Zero model tokens. The probe is read-only by
 * construction: `send` refuses any method outside ALLOWED_METHODS, so nothing
 * here can ever consume or redeem a reset credit.
 *
 * Mapping (per the ACP Codex mapping):
 *   primary / secondary window -> pool "codex", meters "primary" / "secondary"
 *   credits.balance            -> pool "codex-credits", meter "balance" (unit "credits")
 *   rateLimitResetCredits      -> pool "codex-reset-credits" (kind "reserve")
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { SKIPPED, minutesToDuration, slugify, toFiniteNumber, toIso, toMs, unixSecondsToIso, windowLabel } from '../model.mjs';
import { redact, sanitizeError, secretsFromEnv } from '../redact.mjs';
import { NAME, VERSION } from '../version.mjs';
import { CODEX_USAGE_URL, POOL_DEFS, failedPool, makePool, skippedPool } from './common.mjs';
import { TimeoutError, onLines, stopChild } from './proc.mjs';

export const CODEX_BIN = 'codex';
export const CODEX_ARGS = Object.freeze(['app-server']);
const ALLOWED_METHODS = Object.freeze(['initialize', 'initialized', 'account/rateLimits/read']);

const SPENT_STATUS_RE = /^(?:used|redeemed|consumed|expired|spent)$/i;
const PLAN_TYPE_RE = /^[a-z][a-z0-9 _-]{0,23}$/i;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** One rate-limit window -> Meter. Only fields the server reported are set. */
function windowMeter(id, win, now) {
  if (!isObject(win)) return undefined;
  const window = minutesToDuration(win.windowDurationMins);
  const usedPercent = toFiniteNumber(win.usedPercent);
  // Older servers report a delay instead of a timestamp: add it to "now".
  const delay = toFiniteNumber(win.resetsInSeconds);
  const resetsAt = unixSecondsToIso(win.resetsAt) ?? (delay === undefined ? undefined : toIso((toMs(now) ?? Date.now()) + delay * 1000));
  if (window === undefined && usedPercent === undefined && resetsAt === undefined) return undefined;

  const meter = { id, label: windowLabel(window) ?? capitalize(id) };
  if (window) meter.window = window;
  if (usedPercent !== undefined) meter.usedPercent = usedPercent;
  if (resetsAt) meter.resetsAt = resetsAt;
  return meter;
}

/** One limit bucket (a `limitId`) -> pool with primary/secondary meters. */
function limitPool(def, snapshot, now) {
  const meters = [windowMeter('primary', snapshot.primary, now), windowMeter('secondary', snapshot.secondary, now)];
  return makePool(def, { now, meters: meters.filter(Boolean) });
}

function creditsPool(credits, now) {
  if (!isObject(credits)) return undefined;
  if (credits.unlimited === true) {
    // No balance to show: the meter is omitted and the provider's word is kept.
    return makePool(POOL_DEFS.codexCredits, { now, state: 'available', note: 'Unlimited credits' });
  }
  const balance = toFiniteNumber(credits.balance);
  const hasCredits = credits.hasCredits === true;
  if (!hasCredits && !(balance > 0)) return undefined; // account has no credits: nothing to show
  const meters = balance === undefined ? [] : [{ id: 'balance', label: 'Balance', remaining: balance, unit: 'credits' }];
  return makePool(POOL_DEFS.codexCredits, { now, meters, state: hasCredits ? 'available' : undefined });
}

/** Emergency reset credits: a reserve the router never touches by default. */
function resetCreditsPool(reset, now) {
  if (!isObject(reset)) return undefined;
  const available = toFiniteNumber(reset.availableCount);
  if (!(available > 0)) return undefined; // nothing held in reserve
  const nowMs = toMs(now) ?? Date.now();
  const live = (Array.isArray(reset.credits) ? reset.credits : []).filter(
    (credit) => isObject(credit) && !SPENT_STATUS_RE.test(String(credit.status ?? '')),
  );
  const expiries = live
    .map((credit) => toFiniteNumber(credit.expiresAt))
    .filter((unix) => unix !== undefined && unix * 1000 > nowMs)
    .sort((a, b) => a - b);
  const title = live.find((credit) => typeof credit.title === 'string' && credit.title.trim())?.title;
  return makePool(POOL_DEFS.codexResetCredits, {
    now,
    meters: [{ id: 'balance', label: 'Resets available', remaining: available, unit: 'resets' }],
    expiresAt: unixSecondsToIso(expiries[0]),
    note: title ? redact(title.trim()).slice(0, 80) : undefined,
  });
}

/**
 * Pure mapper for the `account/rateLimits/read` result.
 * @param {object} result  The JSON-RPC `result` object.
 * @param {Date|number|string} [now]
 * @returns {import('../model.mjs').Pool[]} On an unrecognized shape: one failed "codex" pool.
 */
export function mapCodexRateLimits(result, now = new Date()) {
  const byLimitId = isObject(result?.rateLimitsByLimitId) ? result.rateLimitsByLimitId : {};
  const main = isObject(byLimitId.codex) ? byLimitId.codex : result?.rateLimits;
  if (!isObject(main)) return [failedPool(POOL_DEFS.codex, 'unrecognized rate-limit response', now)];

  const plan = typeof main.planType === 'string' && PLAN_TYPE_RE.test(main.planType) ? main.planType : undefined;
  const mainLabel = plan ? `Codex ${capitalize(plan)}` : POOL_DEFS.codex.label;
  const pools = [limitPool({ ...POOL_DEFS.codex, label: mainLabel }, main, now)];
  const taken = new Set(Object.values(POOL_DEFS).map((def) => def.id));

  // Any other limit bucket becomes its own informational pool.
  for (const [limitId, snapshot] of Object.entries(byLimitId)) {
    const slug = slugify(limitId);
    if (limitId === 'codex' || !isObject(snapshot) || !slug) continue;
    const base = slug.startsWith('codex-') ? slug : `codex-${slug}`;
    const id = taken.has(base) ? `codex-limit-${slug}` : base;
    const named = typeof snapshot.limitName === 'string' && snapshot.limitName.trim();
    const def = { id, label: named ? snapshot.limitName.trim() : `Codex ${limitId}`, provider: 'codex', kind: 'subscription', canRun: [], url: CODEX_USAGE_URL };
    const pool = limitPool(def, snapshot, now);
    if (pool.meters.length > 0 && !taken.has(id)) {
      taken.add(id);
      pools.push(pool);
    }
  }

  const extras = [creditsPool(main.credits ?? result?.rateLimits?.credits, now), resetCreditsPool(result.rateLimitResetCredits, now)];
  return [...pools, ...extras.filter(Boolean)];
}

/**
 * Run the JSON-RPC exchange against `codex app-server` and resolve with the
 * raw `account/rateLimits/read` result. The child is always stopped; on
 * timeout it is killed hard.
 * @param {{ spawn?: Function, env?: object, timeoutMs?: number }} [options]
 * @returns {Promise<object>}
 */
export function readCodexRateLimits({ spawn = nodeSpawn, env, timeoutMs = 15_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(CODEX_BIN, [...CODEX_ARGS], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let stderr = '';
    const settle = (fn, value, hard = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopChild(child, hard); // the abort listener stays attached until "close": see onAbort
      fn(value);
    };
    const onAbort = () => {
      if (settled) {
        // Settled, but the child may be ignoring SIGTERM: do not rely on the unref'd SIGKILL fallback.
        if (child.exitCode === null && child.signalCode === null) stopChild(child, true);
        return;
      }
      settle(reject, Object.assign(new Error('codex app-server aborted'), { name: 'AbortError' }), true);
    };
    const timer = setTimeout(() => {
      settle(reject, new TimeoutError(`codex app-server timed out after ${Math.round(timeoutMs / 100) / 10}s`), true);
    }, timeoutMs);
    if (signal?.aborted) {
      // Already cancelled: kill the child without starting the handshake.
      child.on('error', () => {});
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const send = (message) => {
      if (!ALLOWED_METHODS.includes(message.method)) throw new Error(`refusing to send method ${message.method}`);
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const rpcError = (step, error) => new Error(`codex ${step} failed: ${error?.message ?? 'unknown error'}`);

    const onMessage = (message) => {
      // Notifications and server-to-client requests carry a `method`: ignore them.
      if (!isObject(message) || 'method' in message) return;
      if (message.id === 1) {
        if (message.error) return settle(reject, rpcError('initialize', message.error));
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read' });
      } else if (message.id === 2) {
        if (message.error) settle(reject, rpcError('rate-limit read', message.error));
        else settle(resolve, message.result);
      }
    };

    onLines(child.stdout, (line) => {
      try {
        onMessage(JSON.parse(line));
      } catch (error) {
        if (!(error instanceof SyntaxError)) settle(reject, error); // non-JSON log lines are skipped
      }
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 4096) stderr += String(chunk);
    });
    child.stdin?.on?.('error', () => {}); // EPIPE when the server dies early; "close" reports it
    child.on('error', (error) => {
      if (child.pid === undefined) signal?.removeEventListener('abort', onAbort); // never spawned: no "close" will follow
      settle(reject, error);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      const detail = stderr.trim().split(/\r?\n/).pop();
      settle(reject, new Error(`codex app-server exited early (code ${code})${detail ? `: ${detail}` : ''}`));
    });

    try {
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: NAME, version: VERSION } } });
    } catch (error) {
      settle(reject, error);
    }
  });
}

/**
 * Probe Codex. Never throws: failures become a pool with `probe.ok === false`.
 * @param {{ deps: { spawn: Function, env: object, now: () => Date, which: Function }, timeoutMs?: number }} context
 * @returns {Promise<import('../model.mjs').Pool[]>}
 */
export async function probeCodex({ deps, timeoutMs }) {
  const now = deps.now();
  try {
    if (!(await deps.which(CODEX_BIN))) {
      return [skippedPool(POOL_DEFS.codex, SKIPPED.NOT_INSTALLED, now, 'codex CLI not found on PATH')];
    }
    const result = await readCodexRateLimits({ spawn: deps.spawn, env: deps.env, timeoutMs, signal: deps.signal });
    return mapCodexRateLimits(result, deps.now());
  } catch (error) {
    const message = sanitizeError(error, { secrets: secretsFromEnv(deps.env) });
    return [failedPool(POOL_DEFS.codex, message, now)];
  }
}
