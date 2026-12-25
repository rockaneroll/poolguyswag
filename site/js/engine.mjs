
/**
 * Playground engine: turns the playground controls into pools and runs the
 * real pgs router and renderers on them.
 *
 * Pure and DOM-free. The pgs core is injected (see createEngine), so the same
 * file runs in the browser (modules from ./core) and in Node tests (modules
 * from src/). Pools are built the way src/demo.mjs builds them: synthetic
 * provider payloads go through the same pure mappers the live probes use.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Head start so "resets in 1h 12m" does not tick to 1h 11m while rendering. */
const SLACK = 30_000;

/** Mirrors TASK_TYPES and COMPLEXITIES in src/model.mjs. */
const TASK_TYPES = Object.freeze(['code', 'review', 'research', 'bulk', 'image']);
const COMPLEXITIES = Object.freeze(['complex', 'normal']);

const MAX_TASK_LENGTH = 120;


/** Grant the "API credits left" slider is measured against (USD). */
const API_CREDITS_GRANTED = 100;

/** Used when "expires in 0 days" is picked: still live, but urgent. */
const EXPIRES_TODAY_OFFSET = 6 * HOUR;

const CORE_FUNCTIONS = Object.freeze([
  'plan',
  'renderBudget',
  'renderPlan',
  'withStatus',
  'buildClaudePools',
  'mapCodexRateLimits',
  'mapDeepseekBalance',
  'manualPool',
]);

/**
 * @typedef {object} PlaygroundState
 * @property {{ claudePlan: boolean, codex: boolean, deepseek: boolean, apiCredits: boolean }} pools Which pools you have.
 * @property {number} claude5h Claude 5h window, percent used (0..100).
 * @property {number} claude7d Claude 7d window, percent used (0..100).
 * @property {number} codex5h Codex 5h window, percent used (0..100).
 * @property {number} codex7d Codex 7d window, percent used (0..100).
 * @property {number} deepseekBalance DeepSeek balance in CNY (0..300).
 * @property {number} apiLeft Claude API credits left in USD (0..100).
 * @property {number} apiExpiresDays Days until the API credits expire (0..30).
 * @property {string} type One of TASK_TYPES.
 * @property {string} complexity One of COMPLEXITIES.
 * @property {boolean} allowPayg The --allow-payg flag: pay-as-you-go pools (DeepSeek) may be chosen.
 * @property {string} task Task text.
 */

/**
 * Initial playground state. Mirrors the numbers of `pgs budget --demo`.
 * @type {Readonly<PlaygroundState>}
 */
export const DEFAULT_STATE = Object.freeze({
  pools: Object.freeze({ claudePlan: true, codex: true, deepseek: true, apiCredits: true }),
  claude5h: 74,
  claude7d: 41,
  codex5h: 12,
  codex7d: 20,
  deepseekBalance: 150,
  apiLeft: 80,
  apiExpiresDays: 13,
  type: 'code',
  complexity: 'normal',
  allowPayg: false,
  task: 'refactor the auth module',
});

/** Number within [min, max]; anything that is not a finite number -> fallback. */
function clampNumber(value, min, max, fallback) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

const clampInt = (value, min, max, fallback) => Math.round(clampNumber(value, min, max, fallback));
const clampMoney = (value, min, max, fallback) => Math.round(clampNumber(value, min, max, fallback) * 100) / 100;
const toBoolean = (value, fallback) => (typeof value === 'boolean' ? value : fallback);

/** Single-line task text, at most MAX_TASK_LENGTH characters; empty -> default task. */
function cleanTask(value) {
  if (typeof value !== 'string') return DEFAULT_STATE.task;
  const text = value.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_LENGTH).trim();
  return text === '' ? DEFAULT_STATE.task : text;
}

/**
 * Clamped, fully populated copy of a (possibly partial or invalid) state.
 * Never mutates its input; missing or invalid fields fall back to DEFAULT_STATE.
 * @param {Partial<PlaygroundState>} [input]
 * @returns {PlaygroundState}
 */
export function normalizeState(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const pools = source.pools !== null && typeof source.pools === 'object' ? source.pools : {};
  const defaults = DEFAULT_STATE;

  return {
    pools: {
      claudePlan: toBoolean(pools.claudePlan, defaults.pools.claudePlan),
      codex: toBoolean(pools.codex, defaults.pools.codex),
      deepseek: toBoolean(pools.deepseek, defaults.pools.deepseek),
      apiCredits: toBoolean(pools.apiCredits, defaults.pools.apiCredits),
    },
    claude5h: clampInt(source.claude5h, 0, 100, defaults.claude5h),
    claude7d: clampInt(source.claude7d, 0, 100, defaults.claude7d),
    codex5h: clampInt(source.codex5h, 0, 100, defaults.codex5h),
    codex7d: clampInt(source.codex7d, 0, 100, defaults.codex7d),
    deepseekBalance: clampMoney(source.deepseekBalance, 0, 300, defaults.deepseekBalance),
    apiLeft: clampMoney(source.apiLeft, 0, 100, defaults.apiLeft),
    apiExpiresDays: clampInt(source.apiExpiresDays, 0, 30, defaults.apiExpiresDays),
    type: TASK_TYPES.includes(source.type) ? source.type : defaults.type,
    complexity: COMPLEXITIES.includes(source.complexity) ? source.complexity : defaults.complexity,
    allowPayg: toBoolean(source.allowPayg, defaults.allowPayg),
    task: cleanTask(source.task),
  };
}

/** Date | epoch ms | ISO string -> epoch ms (current time when unparseable). */
function toEpochMs(now) {
  const ms = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(String(now));
  return Number.isFinite(ms) ? ms : Date.now();
}

/** True for the error the router throws on bad input such as an empty task. */
function isRouterError(error) {
  return error instanceof Error && (error.name === 'RouterError' || error.constructor?.name === 'RouterError');
}

/** Compact one-line summary of a decision. */
function describeRoute(decision) {
  if (!decision) return 'Route -> (enter a task)';
  if (decision.chosen) return `Route -> ${decision.chosen.label} (${decision.chosen.status})`;
  const why = decision.recommendation || decision.reasons?.[0] || 'no pool can take this task right now';
  return `Route -> wait: ${why}`;
}

/**
 * @typedef {object} EngineCore The pgs core functions the engine needs.
 * @property {Function} plan src/router.mjs
 * @property {Function} renderBudget src/render.mjs
 * @property {Function} renderPlan src/render.mjs
 * @property {Function} withStatus src/model.mjs
 * @property {object} DEFAULT_CONFIG src/config.mjs
 * @property {Function} buildClaudePools src/probes/claude.mjs
 * @property {Function} mapCodexRateLimits src/probes/codex.mjs
 * @property {Function} mapDeepseekBalance src/probes/deepseek.mjs
 * @property {Function} manualPool src/probes/manual.mjs
 */

/**
 * @typedef {object} EngineResult
 * @property {object[]} pools Pools with their derived status, in display order.
 * @property {object|null} decision Result of the router's plan(), or null when the router rejects the input.
 * @property {string} budgetText Plain-text `pgs budget` table.
 * @property {string} planText Plain-text `pgs plan` output ('' when there is no decision).
 * @property {string} routeLine One-line summary, always starting with "Route -> ".
 */

/**
 * Creates the playground engine around an injected pgs core.
 * @param {EngineCore} core
 * @returns {{ buildPools: (state?: Partial<PlaygroundState>, now?: Date|number|string) => object[],
 *             run: (state?: Partial<PlaygroundState>, now?: Date|number|string) => EngineResult }}
 */
export function createEngine(core) {
  for (const name of CORE_FUNCTIONS) {
    if (typeof core?.[name] !== 'function') throw new TypeError(`createEngine: core.${name} must be a function`);
  }
  if (core.DEFAULT_CONFIG === null || typeof core.DEFAULT_CONFIG !== 'object') {
    throw new TypeError('createEngine: core.DEFAULT_CONFIG must be an object');
  }

  const { plan, renderBudget, renderPlan, withStatus, DEFAULT_CONFIG } = core;
  const { buildClaudePools, mapCodexRateLimits, mapDeepseekBalance, manualPool } = core;

  /**
   * Pools for the selected providers, built like src/demo.mjs but with the
   * numbers from the state. Reset and expiry times are relative to `now`.
   * @param {Partial<PlaygroundState>} [state]
   * @param {Date|number|string} [now]
   * @returns {object[]} Pools with `source: "demo"`, in display order.
   */
  function buildPools(state, now = new Date()) {
    const s = normalizeState(state);
    const base = toEpochMs(now) + SLACK;
    const iso = (offset) => new Date(base + offset).toISOString();
    const unix = (offset) => Math.floor((base + offset) / 1000);
    const pools = [];

    if (s.pools.claudePlan) {
      // Claude Max plan: a 5-hour window and a weekly window.
      pools.push(
        ...buildClaudePools(
          {
            session: { usedPercent: s.claude5h, resetsAt: iso(1 * HOUR + 12 * MINUTE) },
            week: { usedPercent: s.claude7d, resetsAt: iso(3 * DAY + 6 * HOUR) },
            models: [],
          },
          now,
          { label: 'Claude Max plan' },
        ),
      );
    }

    if (s.pools.codex) {
      // Codex Plus: 5-hour and weekly windows.
      const codexWindows = {
        planType: 'plus',
        primary: { usedPercent: s.codex5h, windowDurationMins: 300, resetsAt: unix(3 * HOUR + 40 * MINUTE) },
        secondary: { usedPercent: s.codex7d, windowDurationMins: 10080, resetsAt: unix(5 * DAY + 2 * HOUR) },
      };
      pools.push(
        ...mapCodexRateLimits(
          {
            rateLimits: codexWindows,
            rateLimitsByLimitId: { codex: codexWindows },
          },
          now,
        ),
      );
    }

    if (s.pools.deepseek) {
      const balance = s.deepseekBalance.toFixed(2);
      pools.push(
        ...mapDeepseekBalance(
          {
            is_available: s.deepseekBalance > 0,
            balance_infos: [{ currency: 'CNY', total_balance: balance, granted_balance: '0.00', topped_up_balance: balance }],
          },
          now,
        ),
      );
    }

    if (s.pools.apiCredits) {
      // Use-it-or-lose-it API credits declared by hand.
      const expiresIn = s.apiExpiresDays > 0 ? s.apiExpiresDays * DAY : EXPIRES_TODAY_OFFSET;
      // The last day that counts as expiring: the head start would push it out.
      const lastDay = s.apiExpiresDays === DEFAULT_CONFIG.thresholds.expiringWithinDays;
      pools.push(
        manualPool(
          {
            id: 'claude-api',
            label: 'Claude API credits',
            provider: 'claude',
            kind: 'credits',
            balance: s.apiLeft,
            granted: API_CREDITS_GRANTED,
            unit: 'USD',
            expiresAt: iso(lastDay ? expiresIn - SLACK : expiresIn),
            note: 'Monthly API credits, no rollover',
          },
          now,
        ),
      );
    }

    return pools.map((pool) => ({ ...pool, source: 'demo' }));
  }

  /**
   * Builds the pools, routes the task and renders both views as plain text.
   * @param {Partial<PlaygroundState>} [state]
   * @param {Date|number|string} [now]
   * @returns {EngineResult}
   */
  function run(state, now = new Date()) {
    const s = normalizeState(state);
    const pools = withStatus(buildPools(s, now), { now });

    let decision = null;
    try {
      decision = plan({ task: s.task, type: s.type, complexity: s.complexity, allowPayg: s.allowPayg, pools, config: DEFAULT_CONFIG, now });
    } catch (error) {
      // Only bad input is expected here; anything else is a real bug.
      if (!isRouterError(error)) throw error;
    }

    return {
      pools,
      decision,
      budgetText: renderBudget(pools, { now, color: false, demo: true }),
      planText: decision ? renderPlan(decision, { color: false, demo: true, showTask: true }) : '',
      routeLine: describeRoute(decision),
    };
  }

  return { buildPools, run };
}
