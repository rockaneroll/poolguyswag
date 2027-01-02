export const COPILOT_BIN = 'gh';
export const COPILOT_RUNNER_BIN = 'copilot';
export const COPILOT_API_PATH = '/copilot_internal/user';

import { SKIPPED, toFiniteNumber, toIso } from '../model.mjs';
import { sanitizeError, secretsFromEnv } from '../redact.mjs';
import { POOL_DEFS, failedPool, makePool, skippedPool } from './common.mjs';
import { runCommand } from './proc.mjs';
import { DEFAULT_CONFIG } from '../config.mjs';

const round2 = (n) => Math.round(n * 100) / 100;
/** A request can count as a third; of 5000 that is 0.0066%. */
const round4 = (n) => Math.round(n * 10_000) / 10_000;

/**
 * Map the JSON returned by `gh api /copilot_internal/user` to pool records.
 * @param {unknown} json
 * @param {Date} [now]
 */
export function mapCopilotUser(json, now = new Date()) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return [failedPool(POOL_DEFS.copilot, 'unrecognized Copilot response', now)];
  }

  const resetsAt = toIso(json.quota_reset_date);
  const snap = json.quota_snapshots?.premium_interactions ?? json.quota_snapshots?.chat;
  // GitHub counts in AI credits since June 2026; older yearly plans still count requests.
  const inCredits = (snap?.token_based_billing ?? json.token_based_billing) === true;
  const planNote = typeof json.copilot_plan === 'string' ? `plan: ${json.copilot_plan}` : undefined;

  if (snap && typeof snap === 'object' && !Array.isArray(snap)) {
    if (snap.unlimited === true) {
      return [
        makePool(POOL_DEFS.copilot, {
          now,
          meters: [],
          state: 'available',
          note: planNote ? `${planNote} (unlimited)` : 'unlimited quota',
        }),
      ];
    }

    const limit = toFiniteNumber(snap.entitlement);
    const remaining = toFiniteNumber(snap.remaining);
    const pctRem = toFiniteNumber(snap.percent_remaining);

    if (limit === undefined && remaining === undefined && pctRem === undefined) {
      return [failedPool(POOL_DEFS.copilot, 'unrecognized Copilot response', now)];
    }

    // A plan without a premium allowance has nothing to use up.
    if (limit === 0 && !(remaining > 0)) {
      return [
        makePool(POOL_DEFS.copilot, {
          now,
          meters: [],
          state: 'unavailable',
          note: [planNote, inCredits ? 'no premium allowance reported' : 'no premium requests included'].filter(Boolean).join('; '),
        }),
      ];
    }

    // The counts are exact; the percentage GitHub sends may be rounded.
    let usedPercent;
    if (limit > 0 && remaining !== undefined) {
      usedPercent = Math.min(100, Math.max(0, ((limit - remaining) / limit) * 100));
    } else if (pctRem !== undefined && limit !== 0) {
      usedPercent = 100 - pctRem;
    }
    if (usedPercent !== undefined) {
      usedPercent = round4(usedPercent);
      if (remaining !== undefined && remaining > 0 && usedPercent > 99.9999) usedPercent = 99.9999;
    }

    const meter = {
      id: 'premium',
      label: inCredits ? 'AI credits' : 'Premium requests',
      window: 'P1M',
      unit: inCredits ? 'credits' : 'requests',
    };
    if (usedPercent !== undefined) meter.usedPercent = usedPercent;
    if (limit !== undefined && remaining !== undefined) meter.used = round2(Math.max(0, limit - remaining));
    if (limit !== undefined) meter.limit = limit;
    if (remaining !== undefined) meter.remaining = remaining;
    if (resetsAt) meter.resetsAt = resetsAt;

    const state =
      (remaining !== undefined && remaining <= 0) || (usedPercent !== undefined && usedPercent >= 100)
        ? 'exhausted'
        : 'available';

    return [makePool(POOL_DEFS.copilot, { now, meters: [meter], state, note: planNote })];
  }

  if (typeof json.copilot_plan === 'string' || typeof json.access_type_sku === 'string') {
    return [
      makePool(POOL_DEFS.copilot, {
        now,
        meters: [],
        state: 'available',
        note: `plan: ${json.copilot_plan ?? json.access_type_sku}`,
      }),
    ];
  }

  return [failedPool(POOL_DEFS.copilot, 'unrecognized Copilot response', now)];
}

/**
 * Probe GitHub Copilot quota through the GitHub CLI.
 * @param {{ deps: any, timeoutMs?: number }} options
 */
export async function probeCopilot({ deps, config, timeoutMs = 15_000 }) {
  const now = deps.now();
  try {
    const bin = await deps.which(COPILOT_BIN);
    if (!bin) {
      return [skippedPool(POOL_DEFS.copilot, SKIPPED.NOT_INSTALLED, now, 'install GitHub CLI (gh) to enable')];
    }

    const { code, stdout, stderr } = await runCommand(COPILOT_BIN, ['api', COPILOT_API_PATH], {
      spawn: deps.spawn,
      env: deps.env,
      timeoutMs,
      signal: deps.signal,
    });

    if (code !== 0) {
      const detail = `${stderr ?? ''} ${stdout ?? ''}`;
      if (/not logged|authentication|gh auth login|\b401\b/i.test(detail)) {
        return [skippedPool(POOL_DEFS.copilot, SKIPPED.NOT_CONFIGURED, now, 'run "gh auth login" to enable')];
      }
      if (/\b403\b|\b404\b|not found|forbidden/i.test(detail)) {
        return [
          makePool(POOL_DEFS.copilot, {
            now,
            meters: [],
            state: 'unavailable',
            note: 'Copilot usage endpoint unavailable; configure a manual pool if needed',
          }),
        ];
      }
      throw new Error(`gh exited with code ${code}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return [failedPool(POOL_DEFS.copilot, 'invalid JSON from gh api', now)];
    }
    const pools = mapCopilotUser(parsed, deps.now());
    // The default command runs the standalone "copilot" CLI. Without it (and
    // without a configured command for this pool) the pool stays visible but
    // is not a routing target.
    const custom = config?.commands?.copilot;
    const overridden = typeof custom === 'string' && custom !== DEFAULT_CONFIG.commands.copilot;
    if (overridden || (await deps.which(COPILOT_RUNNER_BIN))) return pools;
    return pools.map((pool) => (pool.probe?.ok
      ? { ...pool, canRun: [], note: [pool.note, 'copilot CLI not found on PATH; not routed'].filter(Boolean).join('; ') }
      : pool));
  } catch (err) {
    return [failedPool(POOL_DEFS.copilot, sanitizeError(err, { secrets: secretsFromEnv(deps.env) }), now)];
  }
}
