/**
 * The router: a pure function from (task, pools, config, now) to a decision.
 * It spawns nothing and reads no clock or environment of its own.
 *
 * Rules, in order:
 *   1. An explicit pool always wins (warnings, not refusals) — unless it does
 *      not exist, or it is a locked pool (rule 3) that was not allowed: errors.
 *   2. Pools that cannot run the task type, are not installed/configured, are
 *      EXHAUSTED, or hold credits below `minCreditBalance` are skipped. Pools
 *      whose quota is unknown (failed probe, no data) go last, with a warning.
 *   3. Two locks. Pay-as-you-go pools are never selected unless `allowPayg`
 *      is set; then they rank like any other pool. Reserve pools (emergency
 *      reset credits) are never selected unless `allowReserve` is set; even
 *      then they rank after every normal pool.
 *   4. A heavy task (complex, or any bulk job) is blocked from a pool whose
 *      short window (<= 5h) is at or above `shortWindowBlockHeavy`.
 *   5. Expiring first: a pool with a usable balance that expires for good
 *      within `expiringWithinDays` takes the "@expiring" slot of the route
 *      (ahead of the whole route when the route has no such slot), soonest
 *      expiry first. A complex task only goes there when the pool is strong
 *      enough: it runs on the CLI of a plan, or says `complexTasks: true`.
 *      Pools marked `complexTasks: false` never get a complex task.
 *   6. Otherwise the configured route order; ties go to the lower usage.
 *   7. Tight quota changes the pool, never the model: no weaker model is
 *      ever suggested.
 */
import {
  COMPLEXITIES, DEFAULT_THRESHOLDS, ROUTE_EXPIRING, TASK_TYPES,
  balanceOf, deriveStatus, formatCountdown, isExpired, isHeavyTask, expiresWithin, isNum, isShortWindow, maxUsedPercent, toIso, toMs,
} from './model.mjs';
import { buildArgv, formatCommand } from './command.mjs';
import { withEdits } from './edits.mjs';
import { describeMeter, describePool, fmtAmount, fmtClock, fmtPercent, meterName } from './format.mjs';
import { paceWarnings } from './pace.mjs';
import { shownValue } from './disclose.mjs';
import { commandFor } from './probes/common.mjs';
import { SETUP_ADVICE, needsSetup } from './setup.mjs';

/** Bad input to plan(): unknown pool, locked pool, bad type… `code` says which. */
export class RouterError extends Error {
  constructor(message, code = 'ROUTER_ERROR') {
    super(message);
    this.name = 'RouterError';
    this.code = code;
  }
}

// Credits of these providers run on the same CLI as the plans, so they suit complex tasks unless the config says no.
const PLAN_PROVIDERS = ['claude', 'codex'];

const metersOf = (pool) => pool.meters ?? [];
const usedOf = (meter) => (isNum(meter.usedPercent) ? meter.usedPercent : -1);
const isSpendable = (pool) => pool.kind === 'credits' || pool.kind === 'payg';
const labelsOf = (entries) => entries.map((entry) => entry.pool.label).join(', ');

/** The pool's largest reported balance with its unit: "$80.00". */
function balanceText(pool) {
  const balance = balanceOf(pool);
  return fmtAmount(balance, metersOf(pool).find((meter) => meter.remaining === balance)?.unit);
}

/** Meters that stop this task right now: full ones, plus hot short windows for heavy work. */
function limitingMeters(pool, { heavy, thresholds }) {
  const hot = (meter) => heavy && isShortWindow(meter) && usedOf(meter) >= thresholds.shortWindowBlockHeavy;
  return metersOf(pool).filter((meter) => usedOf(meter) >= 100 || hot(meter));
}

/** When the pool can take this task again: the LAST of its limiting meters to reset. */
function readyAt(pool, ctx) {
  const resets = limitingMeters(pool, ctx).map((meter) => toMs(meter.resetsAt));
  if (resets.length === 0 || resets.some((ms) => ms === undefined || ms <= ctx.now)) return undefined;
  return Math.max(...resets);
}

function exhaustedDetail(pool, now) {
  if (isExpired(pool, now)) return 'expired';
  const full = metersOf(pool).filter((meter) => usedOf(meter) >= 100);
  if (full.length > 0) return full.map((meter) => describeMeter(meter, now)).join(' · ');
  return balanceOf(pool) === undefined ? 'limit reached (reported by the provider)' : 'balance used up';
}

/** Rules 2–4 for one pool: eligible, locked, reserve, unknown (last resort) or skip, with the reason. */
function assess(pool, ctx) {
  const { type, heavy, thresholds: t, now } = ctx;
  const status = deriveStatus(pool, { thresholds: t, now });
  const probe = pool.probe ?? {};
  const skip = (why, extra) => ({ pool, status, verdict: 'skip', why, ...extra });
  const unknown = (why) => ({ pool, status, verdict: 'unknown', why: `quota unknown: ${why}` });

  if (!pool.canRun?.includes(type)) {
    return skip(pool.canRun?.length ? `cannot run ${type} tasks` : 'informational only — not a routing target');
  }
  if (probe.skipped) return skip(pool.note ? `${probe.skipped} — ${pool.note}` : probe.skipped);
  if (pool.state === 'unavailable') return skip('unavailable (reported by the provider)');
  const usable = probe.ok === true && status !== 'EXHAUSTED' && status !== 'UNKNOWN';
  const balance = balanceOf(pool);
  const tooLow = isSpendable(pool) && balance !== undefined && balance < t.minCreditBalance;
  const tooWeak = ctx.complex && pool.complexTasks === false;
  if (pool.kind === 'payg' && !ctx.paygAllowed) {
    return skip('pay as you go — never used unless --allow-payg', { paygOnly: usable && !tooLow && !tooWeak });
  }
  if (pool.reserve && !ctx.reserveAllowed) {
    return skip('reserve (emergency reset credits) — never used unless --allow-reserve', { reserveOnly: usable && !tooWeak });
  }
  if (tooWeak && status !== 'EXHAUSTED' && !tooLow) {
    return skip('not for complex tasks ("complexTasks": false in your config)', { tooWeak });
  }
  if (!probe.ok) return unknown(`probe failed (${probe.error ?? 'unknown error'})`);
  if (status === 'UNKNOWN') return unknown('no usage data');
  if (status === 'EXHAUSTED') {
    return skip(`exhausted: ${exhaustedDetail(pool, now)}`, { quota: true, readyAt: readyAt(pool, ctx) });
  }
  if (tooLow) {
    return skip(`balance ${balanceText(pool)} is below the minimum of ${t.minCreditBalance}`, { quota: true });
  }
  const [hot] = heavy ? limitingMeters(pool, ctx).sort((a, b) => usedOf(b) - usedOf(a)) : [];
  if (hot) {
    const reset = formatCountdown(hot.resetsAt, now, { compact: true });
    const why = `blocked: ${meterName(hot)} ${fmtPercent(hot.usedPercent)} used (>=${t.shortWindowBlockHeavy}%) — heavy task moved`;
    const suffix = reset && reset !== 'now' ? ` (resets in ${reset})` : '';
    return skip(why + suffix, { quota: true, blocked: true, readyAt: readyAt(pool, ctx) });
  }
  return { pool, status, verdict: pool.reserve ? 'reserve' : 'eligible' };
}

/** Rule 5: the `expiry` of credits that lapse; `waits` says why they do not go first, when they do not. */
function hardExpiry(pool, ctx) {
  const expiry = toMs(pool.expiresAt);
  const balance = balanceOf(pool);
  if (pool.reserve || expiry === undefined || expiry <= ctx.now) return {};
  if (balance === undefined) return pool.kind === 'credits' ? { expiry, waits: 'balance unknown, so it does not go first' } : {};
  if (balance < ctx.thresholds.minCreditBalance) return {};
  const days = ctx.thresholds.expiringWithinDays;
  const isPlan = pool.kind === 'subscription';
  if (!expiresWithin(pool, days, ctx.now)) return isPlan ? {} : { expiry, waits: `not within ${days}d of expiry yet, so it does not go first` };
  const strong = pool.complexTasks ?? (isPlan || PLAN_PROVIDERS.includes(pool.provider));
  if (ctx.complex && !strong) {
    return { expiry, waits: 'complex tasks go to the plans first ("complexTasks": true on this pool changes that)' };
  }
  return { expiry };
}

/**
 * Rules 5–6: order the eligible pools. A pool named in the route sits at its
 * index; an expiring pool that is not named takes the "@expiring" slot (index
 * -1, ahead of everything, when the route has none); the rest follow the
 * route: plans, then credits, then pay as you go. Credits that have to wait come
 * right after the last plan, and after credits that the route names: prepaid
 * money goes before metered money where the route allows.
 * Ties: sooner expiry, then lower max usedPercent, then display order.
 */
function rank(entries, ctx) {
  const { route } = ctx;
  const slot = route.indexOf(ROUTE_EXPIRING);
  entries.forEach((entry, order) => {
    const listed = route.indexOf(entry.pool.id);
    const { expiry, waits } = hardExpiry(entry.pool, ctx);
    if (listed !== -1) Object.assign(entry, { via: 'route', rank: listed, order });
    else if (expiry !== undefined && !waits) Object.assign(entry, { via: 'expiring', rank: slot, expiry, order });
    else {
      const { kind } = entry.pool;
      const last = route.length + (kind === 'payg' ? 2 : kind === 'subscription' ? 0 : 1);
      Object.assign(entry, { via: 'unlisted', rank: waits && kind !== 'payg' ? undefined : last, expiry, waits, order });
    }
  });
  const ahead = ({ pool, via }) => pool.kind === 'subscription' || (pool.kind !== 'payg' && via === 'route');
  const lastPlan = Math.max(slot, ...entries.filter(ahead).map((entry) => entry.rank ?? slot));
  for (const entry of entries) entry.rank ??= lastPlan + 0.5;
  const load = (entry) => maxUsedPercent(entry.pool) ?? Infinity;
  const soonest = (entry) => entry.expiry ?? Infinity;
  return entries.sort((a, b) => a.rank - b.rank || soonest(a) - soonest(b) || load(a) - load(b) || a.order - b.order);
}

/** Why a ranked pool sits where it does, citing its live numbers. */
function explain(entry, ctx, chosen) {
  const { pool } = entry;
  const usage = describePool(pool, ctx.now);
  if (entry.verdict === 'unknown') return `last resort — ${entry.why}`;
  if (entry.verdict === 'reserve') {
    return `reserve, allowed by --allow-reserve, kept for last: ${usage} — redeem it yourself, poolguyswag never does`;
  }
  if (entry.via === 'expiring') {
    const facts = `${balanceText(pool)} left and expires in ${formatCountdown(pool.expiresAt, ctx.now)}`;
    return chosen
      ? `expiring first: ${pool.label} has ${facts} (hard expiry, no rollover) — spend it before pools that renew`
      : `expiring next: ${facts}`;
  }
  if (entry.via === 'route') {
    return chosen
      ? `route: first pool with room on the ${ctx.type} route (${ctx.route.map((id) => (id === '@expiring' || ctx.knownIds?.has(id) || /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) ? id : '(invalid entry not shown)')).join(' → ')}) — ${usage}`
      : `next on the ${ctx.type} route — ${usage}`;
  }
  return `${chosen ? 'off-route fallback: ' : ''}not on the ${ctx.type} route, but can run ${ctx.type} tasks — ${usage}${entry.waits ? `; ${entry.waits}` : ''}`;
}

/** No pool is usable: say when the first one frees up, and what else is possible. */
function waitAdvice(assessed, ctx) {
  const [next] = assessed.filter((entry) => entry.readyAt !== undefined).sort((a, b) => a.readyAt - b.readyAt);
  const parts = [];
  if (next) {
    const meters = limitingMeters(next.pool, ctx).map(meterName).join(' and ');
    const clock = fmtClock(next.readyAt, ctx.now, ctx.timeZone);
    parts.push(`wait until ${clock} (in ${formatCountdown(next.readyAt, ctx.now)}): ${next.pool.label} has room again once its ${meters} resets`);
  } else {
    const unset = needsSetup(assessed.map((entry) => entry.pool));
    parts.push(unset ? SETUP_ADVICE : 'no pool that can run this reports a reset time — check the usage pages, or top up a credit pool');
  }
  const payg = assessed.find((entry) => entry.paygOnly);
  if (payg) parts.push(`pay-as-you-go option: --allow-payg (${payg.pool.label}: ${describePool(payg.pool, ctx.now)})`);
  const reserve = assessed.find((entry) => entry.reserveOnly);
  if (reserve) parts.push(`emergency option: --allow-reserve (${reserve.pool.label}: ${describePool(reserve.pool, ctx.now)})`);
  const blocked = assessed.find((entry) => entry.blocked);
  if (blocked) parts.push(`to run above the heavy-task line anyway, name the pool: --pool ${blocked.pool.id}`);
  const weak = assessed.find((entry) => entry.tooWeak);
  if (weak) parts.push(`to use a pool marked "complexTasks": false anyway, name it: --pool ${weak.pool.id}`);
  return { recommendation: parts.join('; '), waitUntil: next ? toIso(next.readyAt) : undefined };
}

/**
 * Decide where a task should run.
 *
 * @param {object} input
 * @param {string} input.task                         What to do; becomes one argument of the command.
 * @param {'code'|'review'|'research'|'bulk'|'image'} [input.type]  Default "code".
 * @param {'complex'|'normal'} [input.complexity]     Default "normal". Heavy = complex, or type bulk.
 * @param {string} [input.pool]                       Explicit pool id (rule 1).
 * @param {import('./model.mjs').Pool[]} input.pools  As returned by collectPools().
 * @param {object} [input.config]                     thresholds, routes, commands, allowPayg, allowReserve.
 * @param {boolean} [input.allowPayg]                 Same as config.allowPayg (the --allow-payg flag).
 * @param {boolean} [input.allowReserve]              Same as config.allowReserve (the --allow-reserve flag).
 * @param {boolean} [input.allowEdits]                Add the CLI's own edit option to a built-in command.
 * @param {Date|number|string} [input.now]
 * @param {string} [input.timeZone]                   IANA zone for the "wait until" clock time.
 * @returns {{ task: string, type: string, complexity: string, heavy: boolean,
 *   chosen: {poolId: string, label: string, status: string}|null, reasons: string[],
 *   fallbackChain: {poolId: string, label: string, status: string, why: string}[],
 *   skipped: {poolId: string, label: string, why: string}[],
 *   command: string|null, argv: string[]|null, warnings: string[],
 *   recommendation?: string, waitUntil?: string }}
 *   `command` is the shell-quoted display form of `argv`. With no usable pool,
 *   `chosen` is null and `recommendation` says how long to wait.
 * @throws {RouterError}
 */
export function plan(input = {}) {
  const { type = 'code', complexity = 'normal', pool: explicitId, pools = [], config = {} } = input;
  const task = typeof input.task === 'string' ? input.task.trim() : '';
  if (!task) throw new RouterError('a task description is required', 'NO_TASK');
  if (!TASK_TYPES.includes(type)) {
    throw new RouterError(`unknown task type (use one of: ${TASK_TYPES.join(', ')})`, 'BAD_TYPE');
  }
  if (!COMPLEXITIES.includes(complexity)) {
    throw new RouterError(`unknown complexity (use one of: ${COMPLEXITIES.join(', ')})`, 'BAD_COMPLEXITY');
  }
  const ctx = {
    type,
    heavy: isHeavyTask(type, complexity),
    complex: complexity === 'complex',
    thresholds: { ...DEFAULT_THRESHOLDS, ...config.thresholds },
    now: toMs(input.now) ?? Date.now(),
    paygAllowed: input.allowPayg === true || config.allowPayg === true,
    reserveAllowed: input.allowReserve === true || config.allowReserve === true,
    route: config.routes?.[type] ?? [],
    knownIds: new Set(pools.map((p) => p.id)),
    timeZone: input.timeZone,
  };

  const assessed = pools.map((pool) => assess(pool, ctx));
  const tier = (verdict) => assessed.filter((entry) => entry.verdict === verdict);
  const ranked = [...rank(tier('eligible'), ctx), ...tier('reserve'), ...rank(tier('unknown'), ctx)];
  const reasons = [];
  const warnings = [];
  let chosen = ranked[0];

  if (explicitId !== undefined) {
    chosen = assessed.find((entry) => entry.pool.id === explicitId);
    if (!chosen) {
      const known = pools.map((pool) => pool.id).join(', ') || 'none';
      throw new RouterError(`unknown pool ${shownValue(explicitId)} (known pools: ${known})`, 'UNKNOWN_POOL');
    }
    if (chosen.pool.kind === 'payg' && !ctx.paygAllowed) {
      throw new RouterError(`${shownValue(explicitId)} is a pay-as-you-go pool: it is never selected unless you also pass --allow-payg`, 'PAYG_NOT_ALLOWED');
    }
    if (chosen.pool.reserve && !ctx.reserveAllowed) {
      throw new RouterError(`${shownValue(explicitId)} is a reserve pool (emergency reset credits): it is never selected unless you also pass --allow-reserve`, 'RESERVE_NOT_ALLOWED');
    }
    reasons.push(`--pool ${explicitId}: an explicit choice always wins`, `${chosen.pool.label}: ${describePool(chosen.pool, ctx.now)}`);
    if (chosen.verdict === 'skip' || chosen.verdict === 'unknown') {
      warnings.push(`--pool ${explicitId} honored anyway — ${chosen.why}`);
    }
  } else if (chosen) {
    reasons.push(explain(chosen, ctx, true));
    const squeezed = assessed.filter((entry) => entry.quota);
    if (squeezed.length > 0) {
      reasons.push(`pool switched, model kept: ${labelsOf(squeezed)} ${squeezed.length > 1 ? 'have' : 'has'} no room for this task, so it runs on another pool — never on a weaker model`);
    }
    if (chosen.verdict === 'unknown') warnings.push(`${chosen.pool.label}: ${chosen.why} — running blind`);
  } else {
    reasons.push(
      `no pool has room for a ${ctx.heavy ? 'heavy ' : ''}${type} task right now`,
      'waiting beats downgrading: poolguyswag switches pools, it never suggests a weaker model',
    );
  }

  let argv = null;
  if (chosen) {
    const { pool } = chosen;
    if (chosen.verdict !== 'skip' && chosen.status === 'TIGHT') {
      warnings.push(`${pool.label} is TIGHT: ${describePool(pool, ctx.now)}`);
    }
    for (const text of paceWarnings(pool, ctx.now)) warnings.push(`${pool.label}: ${text}`);
    if (pool.source === 'reported' && pool.note) warnings.push(`${pool.label}: ${pool.note}`);
    // A narrower cap inside the chosen subscription (e.g. one model's weekly limit) is worth a heads-up.
    for (const { pool: other, status } of assessed) {
      const inside = other !== pool && !other.canRun?.length && other.provider === pool.provider && pool.kind === 'subscription';
      if (inside && (status === 'TIGHT' || status === 'EXHAUSTED')) {
        warnings.push(`${other.label}: ${describePool(other, ctx.now)} — a narrower cap inside ${pool.label}; if it bites, switch pool, not model`);
      }
    }
    argv = buildArgv(input.allowEdits === true ? withEdits(pool, config) : commandFor(pool, config.commands ?? {}), task);
    if (!argv) {
      warnings.push(`no command template for ${pool.id}: set "commands.${pool.id}" (or the pool's "command") in your config so exec can run it`);
    }
    if (task.startsWith('-')) warnings.push('the task starts with "-": the target CLI could read it as an option, so exec refuses to run it');
  }

  const describe = ({ pool, status }, why) => ({ poolId: pool.id, label: pool.label, status, why });
  return {
    task,
    type,
    complexity,
    heavy: ctx.heavy,
    chosen: chosen ? { poolId: chosen.pool.id, label: chosen.pool.label, status: chosen.status } : null,
    reasons,
    fallbackChain: ranked.filter((entry) => entry !== chosen).map((entry) => describe(entry, explain(entry, ctx, false))),
    skipped: tier('skip').filter((entry) => entry !== chosen).map(({ pool, why }) => ({ poolId: pool.id, label: pool.label, why })),
    command: argv ? formatCommand(argv) : null,
    argv,
    warnings,
    ...(chosen ? {} : waitAdvice(assessed, ctx)),
  };
}
