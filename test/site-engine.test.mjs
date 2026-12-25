
// Landing-page engine (site/js/engine.mjs) and waste calculator (site/js/waste.mjs).
// The engine gets the REAL pgs core injected, exactly as the browser does with ./core.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_STATE, createEngine, normalizeState } from '../site/js/engine.mjs';
import {
  DEFAULT_PLANS,
  MAX_MONTHLY_USD,
  estimateWaste,
  formatUsd,
  normalizeMonthlyInput,
  normalizeUsedInput,
} from '../site/js/waste.mjs';
import { DEFAULT_CONFIG } from '../src/config.mjs';
import { demoPools } from '../src/demo.mjs';
import { withStatus } from '../src/model.mjs';
import { buildClaudePools } from '../src/probes/claude.mjs';
import { mapCodexRateLimits } from '../src/probes/codex.mjs';
import { mapDeepseekBalance } from '../src/probes/deepseek.mjs';
import { manualPool } from '../src/probes/manual.mjs';
import { renderBudget, renderPlan } from '../src/render.mjs';
import { plan } from '../src/router.mjs';

const NOW = new Date('2026-01-15T12:00:00Z');

const core = {
  plan,
  renderBudget,
  renderPlan,
  withStatus,
  DEFAULT_CONFIG,
  buildClaudePools,
  mapCodexRateLimits,
  mapDeepseekBalance,
  manualPool,
};
const engine = createEngine(core);

/** DEFAULT_STATE with some fields and some pool checkboxes overridden. */
const stateWith = (fields = {}, pools = {}) => ({
  ...DEFAULT_STATE,
  ...fields,
  pools: { ...DEFAULT_STATE.pools, ...pools },
});

const cents = (usd) => Math.round(usd * 100);

// --- engine -----------------------------------------------------------------

test('default state: expiring API credits are burned first', () => {
  const result = engine.run(DEFAULT_STATE, NOW);

  assert.equal(result.decision.chosen.poolId, 'claude-api');
  assert.ok(result.budgetText.includes('Claude API credits'), 'budget lists the API credits');
  assert.ok(result.planText.includes('refactor the auth module'), 'plan shows the task');
  assert.equal(result.routeLine, `Route -> ${result.decision.chosen.label} (${result.decision.chosen.status})`);
});

test('default state builds exactly the pools of --demo', () => {
  assert.deepEqual(engine.buildPools(DEFAULT_STATE, NOW), demoPools(NOW));
  assert.ok(engine.buildPools(DEFAULT_STATE, NOW).every((pool) => pool.source === 'demo'));
  assert.equal(engine.buildPools(DEFAULT_STATE, NOW).length, 4, 'Claude plan, Codex, DeepSeek, API credits');
});

test('run() returns the decision of a direct plan() call', () => {
  const states = [
    DEFAULT_STATE,
    stateWith({ type: 'review', complexity: 'complex', task: 'review the payment flow' }),
    stateWith({ type: 'bulk', claude5h: 95, codex5h: 60 }, { apiCredits: false }),
  ];

  for (const state of states) {
    const result = engine.run(state, NOW);
    const { task, type, complexity } = normalizeState(state);
    const direct = plan({ task, type, complexity, pools: result.pools, config: DEFAULT_CONFIG, now: NOW });
    assert.deepEqual(result.decision, direct);
  }
});

test('DeepSeek stays locked until --allow-payg is on', () => {
  const locked = engine.run(stateWith({ type: 'bulk' }), NOW);
  assert.notEqual(locked.decision.chosen.poolId, 'deepseek');
  assert.match(locked.planText, /DeepSeek \(deepseek\): pay as you go — never used unless\s+--allow-payg/);
  assert.equal(engine.run(stateWith({ type: 'bulk', allowPayg: true }), NOW).decision.chosen.poolId, 'deepseek');
});

test('without API credits a normal code task stays on the Claude plan', () => {
  const result = engine.run(stateWith({}, { apiCredits: false }), NOW);

  assert.equal(result.decision.chosen.poolId, 'claude-plan');
  assert.ok(!result.pools.some((pool) => pool.id === 'claude-api'), 'the unchecked pool is not built');
  assert.ok(!result.budgetText.includes('Claude API credits'), 'the unchecked pool is not listed');
});

test('a complex task moves off a hot Claude 5h window to Codex', () => {
  const result = engine.run(stateWith({ claude5h: 90, complexity: 'complex' }, { apiCredits: false }), NOW);

  assert.equal(result.decision.chosen.poolId, 'codex');
  assert.ok(
    result.decision.skipped.some((entry) => entry.poolId === 'claude-plan'),
    'the Claude plan is reported as skipped',
  );
});

test('image tasks go to Codex', () => {
  const result = engine.run(stateWith({ type: 'image' }), NOW);

  assert.equal(result.decision.chosen.poolId, 'codex');
  assert.ok(result.routeLine.startsWith('Route -> '));
});

test('no pools selected: nothing is chosen and the route line says why', () => {
  const none = { claudePlan: false, codex: false, deepseek: false, apiCredits: false };
  const result = engine.run(stateWith({}, none), NOW);

  assert.deepEqual(engine.buildPools(stateWith({}, none), NOW), []);
  assert.equal(result.pools.length, 0);
  assert.ok(result.decision, 'the router still returns a decision');
  assert.equal(result.decision.chosen, null);

  const { recommendation, reasons } = result.decision;
  const explained = typeof recommendation === 'string' || (Array.isArray(reasons) && reasons.length > 0);
  assert.ok(explained, 'a recommendation or at least one reason is given');

  assert.ok(result.routeLine.startsWith('Route -> '));
  assert.match(result.routeLine, /^Route -> wait: \S/);
  assert.equal(typeof result.budgetText, 'string');
  assert.equal(typeof result.planText, 'string');
});

test('normalizeState clamps numbers and falls back to defaults', () => {
  assert.equal(normalizeState({ claude5h: 150 }).claude5h, 100);
  assert.equal(normalizeState({ claude5h: -5 }).claude5h, 0);
  assert.equal(normalizeState({ type: 'nope' }).type, 'code');
  assert.equal(normalizeState({ task: '   ' }).task, DEFAULT_STATE.task);

  assert.equal(normalizeState({ complexity: 'huge' }).complexity, 'normal');
  assert.equal(normalizeState({ codex7d: 49.6 }).codex7d, 50);
  assert.equal(normalizeState({ codex5h: '73' }).codex5h, 73);
  assert.equal(normalizeState({ claude7d: 'lots' }).claude7d, DEFAULT_STATE.claude7d);
  assert.equal(normalizeState({ deepseekBalance: 999 }).deepseekBalance, 300);
  assert.equal(normalizeState({ apiLeft: -1 }).apiLeft, 0);
  assert.equal(normalizeState({ apiExpiresDays: 45 }).apiExpiresDays, 30);
  assert.equal(normalizeState({ task: 'x'.repeat(500) }).task.length, 120);
  assert.equal(normalizeState({ task: '  fix   the\n bug ' }).task, 'fix the bug');
  assert.deepEqual(normalizeState({ pools: { codex: false, deepseek: 'no' } }).pools, {
    claudePlan: true,
    codex: false,
    deepseek: true,
    apiCredits: true,
  });

  assert.deepEqual(normalizeState(), DEFAULT_STATE);
  assert.deepEqual(normalizeState(null), DEFAULT_STATE);

  const input = Object.freeze({ claude5h: 150, pools: Object.freeze({ codex: false }) });
  const copy = normalizeState(input);
  assert.notEqual(copy, input);
  assert.equal(input.claude5h, 150, 'input is not mutated');
});

test('a task the router rejects gives no decision and a hint', () => {
  // The engine never sends an empty task itself, so blank it on the way in.
  const blankTask = createEngine({ ...core, plan: (input) => plan({ ...input, task: '' }) });
  const result = blankTask.run(DEFAULT_STATE, NOW);

  assert.equal(result.decision, null);
  assert.equal(result.planText, '');
  assert.equal(result.routeLine, 'Route -> (enter a task)');
  assert.ok(result.budgetText.includes('Claude API credits'), 'the budget is still rendered');
});

test('unexpected core errors are not swallowed', () => {
  const broken = createEngine({
    ...core,
    plan: () => {
      throw new RangeError('boom');
    },
  });

  assert.throws(() => broken.run(DEFAULT_STATE, NOW), RangeError);
});

test('createEngine rejects an incomplete core', () => {
  assert.throws(() => createEngine({}), TypeError);
  assert.throws(() => createEngine({ ...core, plan: undefined }), TypeError);
  assert.throws(() => createEngine({ ...core, DEFAULT_CONFIG: null }), TypeError);
});

// --- waste calculator -------------------------------------------------------

test('estimateWaste: unused share of each plan, clamped and exact to the cent', () => {
  const one = (monthlyUsd, usedPercent) => estimateWaste({ plans: [{ name: 'Plan', monthlyUsd, usedPercent }] });

  // Nothing used -> everything wasted; everything used -> nothing wasted.
  assert.equal(one(100, 0).monthlyWasted, 100);
  assert.equal(one(100, 0).rows[0].wastedUsd, 100);
  assert.equal(one(19.99, 0).monthlyWasted, 19.99);
  assert.equal(one(100, 100).monthlyWasted, 0);
  assert.equal(one(19.99, 100).rows[0].wastedUsd, 0);

  // More usage always means less waste.
  for (const monthlyUsd of [100, 19.99]) {
    let previous = Infinity;
    for (let usedPercent = 0; usedPercent <= 100; usedPercent += 10) {
      const wasted = one(monthlyUsd, usedPercent).monthlyWasted;
      assert.ok(wasted < previous, `${monthlyUsd} at ${usedPercent}%: ${wasted} < ${previous}`);
      previous = wasted;
    }
    assert.equal(previous, 0);
  }

  // Clamping.
  assert.equal(one(50_000, 0).rows[0].monthlyUsd, 10_000);
  assert.equal(one(-50, 50).monthlyWasted, 0);
  assert.equal(one(100, 150).monthlyWasted, 0);
  assert.equal(one(100, -20).monthlyWasted, 100);
  assert.equal(one(33.33, 33).monthlyWasted, 22.33);

  // Garbage input -> zeros.
  const zeros = { rows: [], monthlyWasted: 0, yearlyWasted: 0, monthlyTotal: 0, wastedShare: 0 };
  assert.deepEqual(estimateWaste(), zeros);
  assert.deepEqual(estimateWaste(null), zeros);
  assert.deepEqual(estimateWaste({ plans: 'nope' }), zeros);

  const garbage = estimateWaste({
    plans: [null, 'x', { name: 'A', monthlyUsd: 'abc', usedPercent: Number.NaN }, { monthlyUsd: Infinity, usedPercent: {} }],
  });
  assert.equal(garbage.rows.length, 4);
  for (const row of garbage.rows) {
    assert.equal(row.monthlyUsd, 0);
    assert.equal(row.usedPercent, 0);
    assert.equal(row.wastedUsd, 0);
    assert.equal(typeof row.name, 'string');
  }
  assert.equal(garbage.monthlyWasted, 0);
  assert.equal(garbage.yearlyWasted, 0);
  assert.equal(garbage.monthlyTotal, 0);
  assert.equal(garbage.wastedShare, 0);

  // Yearly is exactly twelve months, and the total matches the rows, to the cent.
  const mixed = estimateWaste({
    plans: [
      { name: 'A', monthlyUsd: 19.99, usedPercent: 37 },
      { name: 'B', monthlyUsd: 123.45, usedPercent: 12.5 },
      { name: 'C', monthlyUsd: 0.01, usedPercent: 50 },
    ],
  });
  assert.equal(cents(mixed.yearlyWasted), 12 * cents(mixed.monthlyWasted));
  assert.equal(
    mixed.rows.reduce((sum, row) => sum + cents(row.wastedUsd), 0),
    cents(mixed.monthlyWasted),
  );
  assert.equal(cents(one(100, 0).yearlyWasted), 12 * cents(one(100, 0).monthlyWasted));
});

test('estimateWaste: default plans', () => {
  const result = estimateWaste({ plans: DEFAULT_PLANS });

  assert.deepEqual(
    result.rows.map((row) => [row.name, row.wastedUsd]),
    [
      ['Claude plan', 45],
      ['Codex plan', 12],
      ['API credits', 40],
    ],
  );
  assert.equal(result.monthlyWasted, 97);
  assert.equal(result.yearlyWasted, 1164);
  assert.equal(result.monthlyTotal, 220);
  assert.ok(Math.abs(result.wastedShare - 97 / 220) < 0.001, 'wastedShare is a 0..1 fraction');
});

test('formatUsd formats US dollars', () => {
  assert.equal(formatUsd(1234.56), '$1,234.56');
  assert.equal(formatUsd(97), '$97.00');
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(-0), '$0.00');
  assert.equal(formatUsd(Number.NaN), '$0.00');
  assert.equal(formatUsd(undefined), '$0.00');
});

test('normalizeMonthlyInput: finite, clamped to 0..MAX_MONTHLY_USD, rounded to cents', () => {
  assert.equal(MAX_MONTHLY_USD, 10000);

  // Non-finite and non-numeric input -> 0.
  assert.equal(normalizeMonthlyInput(Number.NaN), 0);
  assert.equal(normalizeMonthlyInput(Infinity), 0);
  assert.equal(normalizeMonthlyInput(-Infinity), 0);
  assert.equal(normalizeMonthlyInput(''), 0);
  assert.equal(normalizeMonthlyInput('abc'), 0);

  // Clamping.
  assert.equal(normalizeMonthlyInput(-5), 0);
  assert.equal(normalizeMonthlyInput(25000), MAX_MONTHLY_USD);

  // Rounding to whole cents.
  assert.equal(normalizeMonthlyInput('12.345'), 12.35);
  assert.equal(normalizeMonthlyInput(19.999), 20);
});

test('normalizeUsedInput: whole percent clamped to 0..100', () => {
  assert.equal(normalizeUsedInput('abc'), 0);
  assert.equal(normalizeUsedInput(-1), 0);
  assert.equal(normalizeUsedInput(101), 100);
  assert.equal(normalizeUsedInput(55.6), 56);
});

test('the credits go first at 14 days on the slider, not at 15', () => {
  const at = (apiExpiresDays) => engine.run({ ...DEFAULT_STATE, complexity: 'normal', apiExpiresDays }, NOW);
  assert.equal(at(14).decision.chosen.poolId, 'claude-api');
  assert.notEqual(at(15).decision.chosen.poolId, 'claude-api');
  assert.match(at(15).planText.replace(/\s+/g, ' '), /expires in 15d; not within 14d of expiry yet, so it does not go first/);
});
