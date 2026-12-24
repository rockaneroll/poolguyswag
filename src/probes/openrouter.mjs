export const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';
export const OPENROUTER_KEY_ENV = 'OPENROUTER_API_KEY';

import { SKIPPED, toFiniteNumber } from '../model.mjs';
import { sanitizeError } from '../redact.mjs';
import { POOL_DEFS, failedPool, makePool, readJson, skippedPool } from './common.mjs';
import { withTimeout } from './proc.mjs';

const round2 = (value) => Math.round(value * 100) / 100;

function toPercent(fraction, remaining) {
  if (!Number.isFinite(fraction)) return undefined;
  let percent = Math.min(100, Math.max(0, round2(fraction * 100)));
  if (remaining !== undefined && remaining > 0) percent = Math.min(percent, 99.99);
  return percent;
}

function resolveNow(deps) {
  const raw = typeof deps?.now === 'function' ? deps.now() : deps?.now;
  if (raw instanceof Date) return raw;
  if (typeof raw === 'number' || typeof raw === 'string') return new Date(raw);
  return new Date();
}

export function mapOpenRouterKey(json, now = new Date()) {
  if (!json || typeof json !== 'object' || !json.data || typeof json.data !== 'object' || Array.isArray(json.data)) {
    return [failedPool(POOL_DEFS.openrouter, 'unrecognized key response', now)];
  }
  const data = json.data;
  const usage = toFiniteNumber(data.usage);
  const limit = toFiniteNumber(data.limit);
  const limitRemaining = toFiniteNumber(data.limit_remaining);

  if (usage === undefined && limit === undefined && limitRemaining === undefined) {
    return [failedPool(POOL_DEFS.openrouter, 'unrecognized key response', now)];
  }

  const meters = [];
  let remaining;
  let rawRemaining;
  if (usage !== undefined || limit !== undefined || limitRemaining !== undefined) {
    const meter = { id: 'balance', label: 'Balance', unit: 'USD' };
    if (limit !== undefined && limit > 0) {
      rawRemaining = limitRemaining !== undefined ? limitRemaining : (usage !== undefined ? Math.max(0, limit - usage) : undefined);
      remaining = limitRemaining ?? (rawRemaining !== undefined ? round2(rawRemaining) : undefined);
      // Rounding is for display only: a positive balance below half a cent must
      // not become 0, which would read as exhausted.
      if (rawRemaining !== undefined && rawRemaining > 0 && remaining === 0) remaining = rawRemaining;
      meter.limit = limit;
      if (remaining !== undefined) meter.remaining = remaining;
      if (usage !== undefined) meter.used = usage;
      let usedPercent;
      if (usage !== undefined) usedPercent = toPercent(usage / limit, rawRemaining);
      else if (remaining !== undefined) usedPercent = toPercent((limit - remaining) / limit, remaining);
      if (usedPercent !== undefined) meter.usedPercent = usedPercent;
    } else if (limitRemaining !== undefined) {
      remaining = limitRemaining;
      meter.remaining = limitRemaining;
      if (usage !== undefined) meter.used = usage;
    } else if (usage !== undefined) {
      meter.used = usage;
    }
    meters.push(meter);
  }

  const exhausted = limit !== undefined && limit > 0 && rawRemaining !== undefined && rawRemaining <= 0;
  const state = exhausted ? 'exhausted' : 'available';

  let note;
  if (data.is_free_tier === true) {
    note = 'free tier';
  } else if (limit === undefined && limitRemaining === undefined && usage !== undefined) {
    note = 'no key limit set';
  }

  return [makePool(POOL_DEFS.openrouter, { now, meters, state, note })];
}

export async function probeOpenRouter({ deps = {}, timeoutMs = 15_000 } = {}) {
  const now = resolveNow(deps);
  const rawKey = deps?.env?.[OPENROUTER_KEY_ENV];
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) {
    return [
      skippedPool(POOL_DEFS.openrouter, SKIPPED.NOT_CONFIGURED, now, 'set OPENROUTER_API_KEY to enable'),
    ];
  }

  try {
    const fetchImpl = deps?.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');

    const signals = [AbortSignal.timeout(timeoutMs)];
    if (deps?.signal) signals.push(deps.signal);
    const signal = AbortSignal.any(signals);

    const request = async () => {
      const response = await fetchImpl(OPENROUTER_KEY_URL, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        throw new Error(`OpenRouter key request failed: HTTP ${response.status}`);
      }
      return readJson(response, 'OpenRouter key request');
    };

    const json = await withTimeout(request(), timeoutMs, 'OpenRouter key request');
    return mapOpenRouterKey(json, now);
  } catch (error) {
    const text = error instanceof Error ? error.message || error.name : String(error);
    return [failedPool(POOL_DEFS.openrouter, sanitizeError(text, { secrets: [key] }), now)];
  }
}
