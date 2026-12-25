// Router rules and their boundaries. plan() is pure: pools in, decision out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { RouterError, plan } from '../src/router.mjs';
import { DAY, HOUR, MIN, NOW, at, claudePlan, codex, credits, deepFreeze, deepseek, meter, pool, resetCredits } from './helpers.mjs';

const config = resolveConfig(undefined);
const TASK = 'refactor the auth module';
const decide = (pools, input = {}) => plan({ task: TASK, pools, config, now: NOW, timeZone: 'UTC', ...input });
const heavy = { complexity: 'complex' };
const chain = (decision) => [decision.chosen?.poolId, ...decision.fallbackChain.map((f) => f.poolId)];
const skippedWhy = (decision, id) => decision.skipped.find((s) => s.poolId === id)?.why;

test('heavy task vs the 5h window: allowed at 69%, moved at 70%', () => {
  assert.equal(decide([claudePlan(69), codex()], heavy).chosen.poolId, 'claude-plan');

  const moved = decide([claudePlan(70), codex()], heavy);
  assert.equal(moved.chosen.poolId, 'codex');
  assert.equal(skippedWhy(moved, 'claude-plan'), 'blocked: 5h window 70% used (>=70%) — heavy task moved (resets in 1h12m)');

  const bulk = decide([claudePlan(74), codex()], { type: 'bulk' });
  assert.equal(bulk.heavy, true, 'any bulk job is heavy');
  assert.equal(bulk.chosen.poolId, 'codex');
  assert.match(skippedWhy(bulk, 'claude-plan'), /^blocked: 5h window 74% used \(>=70%\) — heavy task moved/);
});

test('normal task may use a hot 5h window until it is full', () => {
  for (const percent of [70, 74, 99]) {
    const decision = decide([claudePlan(percent), codex()]);
    assert.equal(decision.chosen.poolId, 'claude-plan', `${percent}%`);
    assert.equal(decision.chosen.status, 'TIGHT');
    assert.match(decision.warnings.join('\n'), /Claude plan is TIGHT: 5h window \d+% used, resets in 1h12m/);
  }
  for (const input of [{}, heavy]) {
    const full = decide([claudePlan(100), codex()], input);
    assert.equal(full.chosen.poolId, 'codex');
    assert.match(skippedWhy(full, 'claude-plan'), /^exhausted: 5h window 100% used/);
  }
});

test('only short windows block heavy work, and the line is configurable', () => {
  assert.equal(decide([claudePlan(10, 90), codex()], heavy).chosen.poolId, 'claude-plan', 'a weekly window at 90% does not block');
  const relaxed = { ...config, thresholds: { ...config.thresholds, shortWindowBlockHeavy: 80 } };
  assert.equal(decide([claudePlan(74), codex()], { ...heavy, config: relaxed }).chosen.poolId, 'claude-plan');
});

test('tight quota switches the pool, never the model', () => {
  const decision = decide([claudePlan(74), codex()], heavy);
  assert.deepEqual(decision.argv, ['codex', 'exec', TASK], 'the stock command of the other pool, nothing added');
  assert.match(decision.reasons.join('\n'), /pool switched, model kept: Claude plan has no room .* never on a weaker model/);
  const stuck = decide([claudePlan(100)]);
  assert.match(stuck.reasons.join('\n'), /never suggests a weaker model/);
  for (const d of [decision, stuck]) assert.doesNotMatch(JSON.stringify(d), /--model|downgrade to|smaller model|cheaper model/i);
});

test('expiring first: hard-expiry credits beat renewing pools, soonest expiry first', () => {
  const pools = [claudePlan(), codex(), credits('late', 50, 10 * DAY), credits('soon', 50, 5 * DAY)];
  const decision = decide(pools);
  assert.deepEqual(chain(decision), ['soon', 'late', 'claude-plan', 'codex']);
  assert.match(decision.reasons[0], /^expiring first: soon has \$50\.00 left and expires in 5d \(hard expiry, no rollover\)/);
  assert.equal(decision.command, `runner '${TASK}'`);

  const noSlot = { ...config, routes: { ...config.routes, code: ['codex', 'claude-plan'] } };
  assert.deepEqual(chain(decide(pools, { config: noSlot })), ['soon', 'late', 'codex', 'claude-plan'], 'still first without an @expiring slot');
});

test('expiring credits are not burned when they are dust, expired or cannot run the task', () => {
  const decision = decide([claudePlan(), credits('dust', 1.5, 2 * DAY), credits('gone', 50, -DAY)]);
  assert.equal(decision.chosen.poolId, 'claude-plan');
  assert.equal(skippedWhy(decision, 'dust'), 'balance $1.50 is below the minimum of 2');
  assert.equal(skippedWhy(decision, 'gone'), 'exhausted: expired');

  const review = decide([claudePlan(), codex(), credits('code-only', 50, 5 * DAY, { canRun: ['code'] })], { type: 'review' });
  assert.deepEqual(chain(review), ['codex', 'claude-plan']);
  assert.equal(skippedWhy(review, 'code-only'), 'cannot run review tasks');
});

test('default routes per task type', () => {
  const pools = [claudePlan(), codex(), deepseek(), credits('soon', 50, 5 * DAY)];
  const order = (type) => chain(decide(pools, { type, allowPayg: true }));
  assert.deepEqual(order('code'), ['soon', 'claude-plan', 'codex', 'deepseek']);
  assert.deepEqual(order('review'), ['soon', 'codex', 'claude-plan', 'deepseek']);
  assert.deepEqual(order('research'), ['soon', 'claude-plan', 'codex', 'deepseek']);
  assert.deepEqual(order('bulk'), ['deepseek', 'soon', 'codex', 'claude-plan'], 'bulk starts with the metered balance once it is allowed');
});

test('image tasks only ever go to Codex', () => {
  const pools = [claudePlan(), codex(), deepseek(), credits('soon', 50, 5 * DAY)];
  const decision = decide(pools, { type: 'image' });
  assert.deepEqual(chain(decision), ['codex']);
  for (const id of ['claude-plan', 'deepseek', 'soon']) assert.equal(skippedWhy(decision, id), 'cannot run image tasks');
  assert.equal(decide([claudePlan(), codex(100), deepseek()], { type: 'image' }).chosen, null, 'no silent fallback to a pool that cannot do it');
});

test('reserve credits are never chosen unless explicitly allowed', () => {
  const dry = [claudePlan(100), codex(100), resetCredits()];
  const refused = decide(dry);
  assert.equal(refused.chosen, null);
  assert.match(skippedWhy(refused, 'codex-reset-credits'), /^reserve .* never used unless --allow-reserve$/);
  assert.match(refused.recommendation, /emergency option: --allow-reserve \(Codex reset credits: 1 reset left/);

  for (const input of [{ allowReserve: true }, { config: { ...config, allowReserve: true } }]) {
    const allowed = decide(dry, input);
    assert.equal(allowed.chosen.poolId, 'codex-reset-credits');
    assert.match(allowed.reasons[0], /^reserve, allowed by --allow-reserve/);
  }
  assert.deepEqual(chain(decide([resetCredits(), claudePlan(), codex()], { allowReserve: true })), ['claude-plan', 'codex', 'codex-reset-credits'], 'even when allowed, the reserve comes last');
  assert.throws(() => decide(dry, { pool: 'codex-reset-credits' }), (error) => error instanceof RouterError && error.code === 'RESERVE_NOT_ALLOWED');
  assert.equal(decide(dry, { pool: 'codex-reset-credits', allowReserve: true }).chosen.poolId, 'codex-reset-credits');
});

test('an explicit --pool always wins, with warnings instead of refusals', () => {
  const blocked = decide([claudePlan(74), codex()], { ...heavy, pool: 'claude-plan' });
  assert.equal(blocked.chosen.poolId, 'claude-plan');
  assert.equal(blocked.reasons[0], '--pool claude-plan: an explicit choice always wins');
  assert.match(blocked.warnings[0], /^--pool claude-plan honored anyway — blocked: 5h window 74% used/);
  assert.deepEqual(blocked.argv, ['claude', '-p', TASK]);

  const full = decide([claudePlan(100), codex()], { pool: 'claude-plan' });
  assert.deepEqual([full.chosen.poolId, full.chosen.status], ['claude-plan', 'EXHAUSTED']);
  assert.match(full.warnings[0], /honored anyway — exhausted/);

  assert.equal(decide([claudePlan(), codex()], { pool: 'codex' }).chosen.poolId, 'codex', 'beats the route order too');
  assert.throws(() => decide([claudePlan(), codex()], { pool: 'nope' }), (error) => error.code === 'UNKNOWN_POOL' && /known pools: claude-plan, codex/.test(error.message));
});

test('no eligible pool: wait for the earliest reset instead of downgrading', () => {
  const decision = decide([claudePlan(100), codex(100)]);
  assert.deepEqual([decision.chosen, decision.command, decision.argv], [null, null, null]);
  assert.equal(decision.waitUntil, at(72 * MIN));
  assert.match(decision.recommendation, /^wait until 16:12 \(in 1h 12m\): Claude plan has room again once its 5h window resets/);

  const bothFull = pool('claude-plan', { provider: 'claude', meters: [meter('five_hour', 'PT5H', 100, HOUR), meter('seven_day', 'P7D', 100, 3 * DAY)] });
  assert.equal(decide([bothFull]).waitUntil, at(3 * DAY), 'a pool is free only after its last full window resets');

  const blockedOnly = decide([claudePlan(74)], heavy);
  assert.equal(blockedOnly.chosen, null);
  assert.match(blockedOnly.recommendation, /^wait until 16:12 .*; to run above the heavy-task line anyway, name the pool: --pool claude-plan$/);
  assert.match(decide([credits('c', 0)]).recommendation, /^no pool that can run this reports a reset time/);
});

test('pools with unknown quota are a last resort, with a warning', () => {
  const broken = pool('claude-plan', { label: 'Claude plan', provider: 'claude', probe: { ok: false, error: 'timed out' } });
  const missing = pool('deepseek', { provider: 'deepseek', kind: 'payg', probe: { ok: false, skipped: 'not configured' } });
  const decision = decide([broken, missing, codex()]);
  assert.deepEqual(chain(decision), ['codex', 'claude-plan']);
  assert.equal(decision.fallbackChain[0].why, 'last resort — quota unknown: probe failed (timed out)');
  assert.equal(skippedWhy(decision, 'deepseek'), 'not configured');

  const blind = decide([broken]);
  assert.equal(blind.chosen.poolId, 'claude-plan');
  assert.match(blind.warnings.join('\n'), /quota unknown: probe failed \(timed out\) — running blind/);
});

test('ties go to the pool with lower usage; reasons cite live numbers', () => {
  const routes = { ...config.routes, code: [] };
  const busy = pool('busy', { command: 'a {task}', meters: [meter('w', 'P7D', 60)] });
  const idle = pool('idle', { command: 'b {task}', meters: [meter('w', 'P7D', 20)] });
  assert.deepEqual(chain(decide([busy, idle], { config: { ...config, routes } })), ['idle', 'busy']);

  const decision = decide([claudePlan(30), codex()]);
  assert.equal(decision.reasons[0], 'route: first pool with room on the code route (@expiring → claude-plan → codex → deepseek → cursor → copilot → gemini → openrouter) — 5h window 30% used, resets in 1h12m · 7d window 41% used, resets in 3d');
  assert.match(decision.fallbackChain[0].why, /^next on the code route — 5h window 12% used, resets in 3h40m/);
});

test('the task is one shell-quoted argument; bad input is rejected', () => {
  const task = "fix the user's login; echo $(whoami)";
  const decision = decide([claudePlan()], { task });
  assert.deepEqual(decision.argv, ['claude', '-p', task]);
  assert.equal(decision.command, "claude -p 'fix the user'\\''s login; echo $(whoami)'");
  for (const [input, code] of [[{ task: '  ' }, 'NO_TASK'], [{ type: 'poetry' }, 'BAD_TYPE'], [{ complexity: 'huge' }, 'BAD_COMPLEXITY']]) {
    assert.throws(() => decide([claudePlan()], input), (error) => error instanceof RouterError && error.code === code);
  }
});

test('plan() is pure: frozen inputs, same answer twice', () => {
  const pools = deepFreeze([claudePlan(74), codex(), deepseek(), resetCredits(), credits('soon', 50, 5 * DAY)]);
  const frozen = deepFreeze(structuredClone(config));
  const input = { ...heavy, config: frozen };
  assert.deepEqual(decide(pools, input), decide(pools, input));
});
