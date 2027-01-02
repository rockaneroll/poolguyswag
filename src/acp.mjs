/**
 * Internal pools -> ACP "Quotas and Limits" snapshot.
 *
 * Implements the snapshot shape of the Agent Client Protocol RFD "Quotas and
 * Limits" (Draft, unstable): { pools: QuotaPool[], _meta? }. poolguyswag is
 * not an ACP agent. The budget command and stdio responder share this shape.
 *
 * Rules taken from the RFD:
 *   - a value the provider did not report stays absent (never 0, never guessed)
 *   - a snapshot has no timestamp, so ours lives only in `_meta.poolguyswag`
 *   - `state` absent means "we do not know"; `unavailable` + `description`
 *     explains a pool that cannot be used for a non-quota reason
 *   - ACP has no expiry or reserve concept, so those (and our badge) travel
 *     only in each pool's `_meta.poolguyswag`
 */
import { DEFAULT_THRESHOLDS, deriveStatus, isNum, toIso } from './model.mjs';
import { NAME, VERSION } from './version.mjs';

export const ACP_SPEC = 'ACP RFD Quotas and Limits (Draft, unstable)';
export const ACP_SPEC_URL = 'https://agentclientprotocol.com/rfds/quotas-and-limits';
export const ACP_STATUS_UPDATE_METHOD = 'quota/status_update';

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const isAbsoluteUrl = (value) => typeof value === 'string' && /^https?:\/\/\S+$/.test(value);

/** QuotaPool.description: why a pool is unusable, or the pool's own note. */
function describePool(pool) {
  const probe = pool.probe ?? {};
  if (probe.skipped) return capitalize(probe.skipped) + (pool.note ? `: ${pool.note}` : '');
  const text = probe.ok ? pool.note : `Probe failed: ${probe.error ?? 'unknown error'}`;
  if (!pool.offPlan || text === pool.offPlan) return text || undefined;
  return text ? `${text}; ${pool.offPlan}` : pool.offPlan;
}

/**
 * QuotaPoolState: whether the pool can be used now.
 *   skipped probe (CLI missing, key not set) -> "unavailable"
 *   failed probe / no data                   -> absent: we do not know
 *   EXHAUSTED badge                          -> "exhausted"
 *   otherwise                                -> "available"
 */
function poolState(pool, badge) {
  if (pool.probe?.skipped) return 'unavailable';
  if (!pool.probe?.ok) return undefined;
  if (badge === 'EXHAUSTED') return 'exhausted';
  if (pool.state === 'unavailable') return 'unavailable';
  if (badge === 'UNKNOWN') return undefined;
  return 'available';
}

/**
 * QuotaMeterStatus: how close one meter is to its limit, as judged by us.
 *   percentage meters: exceeded at >= 100, warning at >= thresholds.tight
 *   balance meters:    exceeded at <= 0, warning when a spendable balance is
 *                      below thresholds.minCreditBalance
 *   no numbers:        absent
 */
function meterStatus(meter, pool, thresholds) {
  if (isNum(meter.usedPercent)) {
    if (meter.usedPercent >= 100) return 'exceeded';
    return meter.usedPercent >= thresholds.tight ? 'warning' : 'ok';
  }
  if (isNum(meter.remaining)) {
    if (meter.remaining <= 0) return 'exceeded';
    const spendable = pool.kind === 'credits' || pool.kind === 'payg';
    return spendable && meter.remaining < thresholds.minCreditBalance ? 'warning' : 'ok';
  }
  return undefined;
}

/** One internal Meter -> ACP QuotaMeter (fields in RFD order, unknowns omitted). */
function toAcpMeter(meter, pool, thresholds) {
  const out = { meterId: meter.id };
  if (meter.label) out.label = meter.label;
  for (const key of ['usedPercent', 'used', 'limit', 'remaining']) {
    if (isNum(meter[key])) out[key] = meter[key];
  }
  if (typeof meter.unit === 'string' && meter.unit) out.unit = meter.unit;
  if (typeof meter.window === 'string' && meter.window) out.window = meter.window;
  const resetsAt = toIso(meter.resetsAt);
  if (resetsAt) out.resetsAt = resetsAt;
  const status = meterStatus(meter, pool, thresholds);
  if (status) out.status = status;
  // Reset prose we could not convert is kept as an extension, not as resetsAt.
  if (meter.resetsRaw) out._meta = { [NAME]: { resetsRaw: meter.resetsRaw } };
  return out;
}

/** One internal Pool -> ACP QuotaPool. */
function toAcpPool(pool, { thresholds, now }) {
  const badge = deriveStatus(pool, { thresholds, now });
  const out = { poolId: pool.id };
  if (pool.label) out.label = pool.label;
  const description = describePool(pool);
  if (description) out.description = description;
  if (isAbsoluteUrl(pool.url)) out.url = pool.url;
  const state = poolState(pool, badge);
  if (state) out.state = state;
  out.meters = (pool.meters ?? []).map((meter) => toAcpMeter(meter, pool, thresholds));

  const meta = { badge, provider: pool.provider, kind: pool.kind, source: pool.source };
  const checkedAt = toIso(pool.checkedAt);
  if (checkedAt) meta.checkedAt = checkedAt;
  const expiresAt = toIso(pool.expiresAt);
  if (expiresAt) meta.expiresAt = expiresAt;
  if (pool.reserve) meta.reserve = true;
  out._meta = { [NAME]: meta };
  return out;
}

/**
 * Build an ACP quota snapshot from internal pools.
 * @param {import('./model.mjs').Pool[]} pools  In display order.
 * @param {{ thresholds?: object, config?: { thresholds?: object }, now?: Date|number|string }} [options]
 * @returns {{ pools: object[], _meta: object }}
 */
export function toAcp(pools, options = {}) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(options.thresholds ?? options.config?.thresholds) };
  const now = options.now ?? new Date();
  return {
    pools: (pools ?? []).map((pool) => toAcpPool(pool, { thresholds, now })),
    _meta: {
      [NAME]: {
        version: VERSION,
        spec: ACP_SPEC,
        specUrl: ACP_SPEC_URL,
        generatedAt: toIso(now) ?? new Date().toISOString(),
      },
    },
  };
}

/** Wrap a snapshot as the JSON-RPC notification an ACP agent would send. */
export function toAcpJsonRpc(snapshot) {
  return { jsonrpc: '2.0', method: ACP_STATUS_UPDATE_METHOD, params: snapshot };
}
