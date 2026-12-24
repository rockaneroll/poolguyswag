/**
 * DeepSeek balance probe.
 *
 * Runs only when DEEPSEEK_API_KEY is set: one GET to the balance endpoint
 * (no model call, zero tokens). Without the key the pool is reported as
 * "not configured" and no request is made. The key is sent only in the
 * Authorization header and is masked in every error message.
 *
 * Response: { is_available, balance_infos: [{ currency, total_balance,
 * granted_balance, topped_up_balance }] } with decimal strings.
 */
import { SKIPPED, toFiniteNumber } from '../model.mjs';
import { sanitizeError } from '../redact.mjs';
import { POOL_DEFS, failedPool, makePool, readJson, skippedPool } from './common.mjs';
import { withTimeout } from './proc.mjs';

export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance';
export const DEEPSEEK_KEY_ENV = 'DEEPSEEK_API_KEY';

/** ISO 4217 code in uppercase, or undefined: a unit is never guessed. */
function currencyCode(value) {
  return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : undefined;
}

/**
 * Pure mapper for the balance response.
 * One meter per currency: "balance" when there is a single one, otherwise
 * "balance_cny", "balance_usd"… Amounts are in the currency's main unit.
 * A zero balance next to a funded currency is left out (no stray "$0.00"
 * row); when no currency is funded every row stays, so the empty balance shows.
 * @param {object} json
 * @param {Date|number|string} [now]
 * @returns {import('../model.mjs').Pool[]} One "deepseek" pool (failed when the shape is unknown).
 */
export function mapDeepseekBalance(json, now = new Date()) {
  if (!Array.isArray(json?.balance_infos)) {
    return [failedPool(POOL_DEFS.deepseek, 'unrecognized balance response', now)];
  }
  const reported = json.balance_infos
    .map((info) => ({ currency: currencyCode(info?.currency), total: toFiniteNumber(info?.total_balance) }))
    .filter((row) => row.total !== undefined);
  const rows = reported.some((row) => row.total > 0) ? reported.filter((row) => row.total !== 0) : reported;

  const usedIds = new Set();
  const meters = rows.map(({ currency, total }, index) => {
    let id = rows.length === 1 ? 'balance' : `balance_${currency ? currency.toLowerCase() : index + 1}`;
    if (usedIds.has(id)) id = `${id}_${index + 1}`;
    usedIds.add(id);
    const meter = { id, label: rows.length > 1 && currency ? `Balance (${currency})` : 'Balance', remaining: total };
    if (currency) meter.unit = currency;
    return meter;
  });

  // `is_available` is the provider's own verdict on whether the balance can pay for calls.
  const state = json.is_available === true ? 'available' : json.is_available === false ? 'exhausted' : undefined;
  return [makePool(POOL_DEFS.deepseek, { now, meters, state })];
}

async function fetchBalance(fetchImpl, key, timeoutMs, signal) {
  const response = await fetchImpl(DEEPSEEK_BALANCE_URL, {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
    redirect: 'error', // the key must never follow a redirect to another host
    signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`DeepSeek balance request failed: HTTP ${response.status}`);
  return readJson(response, 'DeepSeek balance request');
}

/**
 * Probe the DeepSeek balance. Never throws: failures become a pool with
 * `probe.ok === false` and a sanitized error.
 * @param {{ deps: { fetch: Function, env: object, now: () => Date }, timeoutMs?: number }} context
 * @returns {Promise<import('../model.mjs').Pool[]>}
 */
export async function probeDeepseek({ deps, timeoutMs = 15_000 }) {
  const now = deps.now();
  const rawKey = deps.env?.[DEEPSEEK_KEY_ENV];
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) {
    return [skippedPool(POOL_DEFS.deepseek, SKIPPED.NOT_CONFIGURED, now, `set ${DEEPSEEK_KEY_ENV} to enable`)];
  }
  try {
    const json = await withTimeout(
      fetchBalance(deps.fetch, key, timeoutMs, deps.signal),
      timeoutMs,
      'DeepSeek balance request',
    );
    return mapDeepseekBalance(json, deps.now());
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    const code = error?.cause?.code; // e.g. ENOTFOUND behind a bare "fetch failed"
    const text = timedOut ? 'DeepSeek balance request timed out' : `${error?.message ?? error}${code ? ` (${code})` : ''}`;
    return [failedPool(POOL_DEFS.deepseek, sanitizeError(text, { secrets: [key] }), now)];
  }
}
