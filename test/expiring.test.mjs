// Which expiring credits go ahead of the plans, and which have to wait.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, resolveConfig } from '../src/config.mjs';
import { manualPool } from '../src/probes/manual.mjs';
import { plan } from '../src/router.mjs';
import { DAY, HOUR, NOW, at, claudePlan, codex, credits, deepseek, meter, pool } from './helpers.mjs';

const config = resolveConfig(undefined);
const decide = (pools, input = {}) => plan({ task: 'refactor auth', pools, config, now: NOW, timeZone: 'UTC', ...input });
const chain = (decision) => [decision.chosen?.poolId, ...decision.fallbackChain.map((f) => f.poolId)];
const whyNext = (decision, id) => decision.fallbackChain.find((f) => f.poolId === id)?.why;
const complex = { complexity: 'complex' };

test('credits go first only inside expiringWithinDays, boundary included', () => {
  const order = (expiresIn, cfg = config) => chain(decide([claudePlan(), codex(), credits('grant', 50, expiresIn)], { config: cfg }));
  assert.deepEqual(order(14 * DAY), ['grant', 'claude-plan', 'codex']);
  assert.deepEqual(order(14 * DAY + 1), ['claude-plan', 'codex', 'grant']);
  const wider = resolveConfig({ thresholds: { expiringWithinDays: 30 } });
  assert.deepEqual(order(20 * DAY, wider), ['grant', 'claude-plan', 'codex']);
  assert.deepEqual(order(31 * DAY, wider), ['claude-plan', 'codex', 'grant']);
});

test('credits that expire later say why they wait, and still run when the plans are full', () => {
  const far = credits('grant', 50, 20 * DAY);
  assert.match(whyNext(decide([claudePlan(), codex(), far]), 'grant'), /expires in 20d; not within 14d of expiry yet, so it does not go first$/);
  const last = decide([claudePlan(100), codex(100), far]);
  assert.equal(last.chosen.poolId, 'grant');
  assert.match(last.reasons[0], /^off-route fallback: /);
});

test('a route without an @expiring slot treats far credits the same way', () => {
  const noSlot = { ...config, routes: { ...config.routes, code: ['codex', 'claude-plan'] } };
  const pools = [claudePlan(), codex(), credits('far', 50, 20 * DAY), credits('near', 50, 5 * DAY)];
  assert.deepEqual(chain(decide(pools, { config: noSlot })), ['near', 'codex', 'claude-plan', 'far']);
});

test('a pool named in the route keeps its place however far its expiry is', () => {
  const named = { ...config, routes: { ...config.routes, code: ['grant', 'codex'] } };
  assert.deepEqual(chain(decide([codex(), credits('grant', 50, 200 * DAY)], { config: named, ...complex })), ['grant', 'codex']);
  const second = { ...config, routes: { ...config.routes, code: ['codex', 'grant'] } };
  assert.deepEqual(chain(decide([codex(), credits('grant', 50, 5 * DAY)], { config: second })), ['codex', 'grant'], 'and however close');
});

test('a complex task goes to the plans before expiring credits of unknown strength', () => {
  const pools = [claudePlan(), codex(), credits('grant', 50, 5 * DAY)];
  const decision = decide(pools, complex);
  assert.deepEqual(chain(decision), ['claude-plan', 'codex', 'grant']);
  assert.match(whyNext(decision, 'grant'), /expires in 5d; complex tasks go to the plans first \("complexTasks": true on this pool changes that\)$/);
  assert.deepEqual(chain(decide(pools)), ['grant', 'claude-plan', 'codex'], 'a normal task still spends it first');
  assert.deepEqual(chain(decide(pools, { type: 'bulk' })), ['grant', 'codex', 'claude-plan'], 'bulk is volume, not difficulty');
});

test('expiring credits that run on the same CLI as a plan go first for complex tasks too', () => {
  for (const provider of ['claude', 'codex']) {
    const pools = [claudePlan(), codex(), credits('grant', 50, 5 * DAY, { provider })];
    assert.equal(decide(pools, complex).chosen.poolId, 'grant', provider);
  }
});

test('complexTasks: true lets the pool go first, false keeps complex tasks away', () => {
  const strong = [claudePlan(), codex(), credits('grant', 50, 5 * DAY, { complexTasks: true })];
  assert.equal(decide(strong, complex).chosen.poolId, 'grant');

  const weak = [claudePlan(), codex(), credits('grant', 50, 5 * DAY, { provider: 'claude', complexTasks: false })];
  const decision = decide(weak, complex);
  assert.deepEqual(chain(decision), ['claude-plan', 'codex']);
  assert.equal(decision.skipped[0].why, 'not for complex tasks ("complexTasks": false in your config)');
  assert.equal(decide(weak).chosen.poolId, 'grant', 'a normal task still spends it first');
  assert.equal(decide(weak, { type: 'bulk' }).chosen.poolId, 'grant', 'so does a bulk task');
  const named = { ...config, routes: { ...config.routes, code: ['grant', 'codex'] } };
  assert.deepEqual(chain(decide(weak, { ...complex, config: named })), ['codex', 'claude-plan'], 'naming it on a route does not change that');

  const only = decide([claudePlan(100), codex(100), weak[2]], complex);
  assert.equal(only.chosen, null, 'waiting beats a pool marked too weak');
  assert.match(only.recommendation, /--pool grant/);
  const forced = decide(weak, { ...complex, pool: 'grant' });
  assert.equal(forced.chosen.poolId, 'grant');
  assert.match(forced.warnings.join('\n'), /--pool grant honored anyway — not for complex tasks/);
});

test('several expiring pools: soonest first, far ones after the route', () => {
  const pools = [credits('far', 50, 40 * DAY), credits('ten', 50, 10 * DAY), claudePlan(), credits('soon', 50, HOUR)];
  assert.deepEqual(chain(decide(pools)), ['soon', 'ten', 'claude-plan', 'far']);
});

test('waiting credits: soonest first among themselves, whatever the config order', () => {
  const full = [claudePlan(100), codex(100)];
  assert.deepEqual(chain(decide([...full, credits('d60', 50, 60 * DAY), credits('d20', 50, 20 * DAY)])), ['d20', 'd60']);
  assert.deepEqual(chain(decide([...full, credits('d10', 50, 10 * DAY), credits('d1', 50, DAY)], complex)), ['d1', 'd10']);
});

test('waiting credits come after every plan, also one the route does not name', () => {
  const grant = (expiresIn) => pool('grant', { kind: 'credits', expiresAt: at(expiresIn), meters: [{ id: 'balance', remaining: 80, usedPercent: 20, unit: 'USD' }] });
  for (const code of [['@expiring', 'codex'], ['@expiring'], []]) {
    const custom = { ...config, routes: { ...config.routes, code } };
    assert.deepEqual(chain(decide([claudePlan(), codex(100), grant(5 * DAY)], { ...complex, config: custom })), ['claude-plan', 'grant'], JSON.stringify(code));
    assert.deepEqual(chain(decide([claudePlan(), codex(100), grant(50 * DAY)], { config: custom })), ['claude-plan', 'grant'], JSON.stringify(code));
  }
});

test('waiting credits are spent before metered money, unless the route puts that first', () => {
  const far = credits('grant', 50, 20 * DAY);
  const order = (pools, input) => chain(decide([...pools, deepseek(), far], { allowPayg: true, ...input }));
  assert.deepEqual(order([claudePlan(), codex()]), ['claude-plan', 'codex', 'grant', 'deepseek']);
  assert.deepEqual(order([claudePlan(100), codex(100)]), ['grant', 'deepseek']);
  assert.deepEqual(order([claudePlan(), codex()], { type: 'bulk' }), ['deepseek', 'codex', 'claude-plan', 'grant']);
});

test('metered money the route does not name comes after plans and waiting credits', () => {
  const far = credits('grant', 50, 60 * DAY);
  const metered = pool('metered', { kind: 'payg', meters: [{ id: 'balance', remaining: 50, unit: 'USD' }] });
  const extra = pool('copilot', { meters: [meter('month', 'P1M', 90, 10 * DAY)] });
  for (const code of [['@expiring', 'claude-plan'], ['claude-plan'], ['@expiring'], []]) {
    const custom = { ...config, routes: { ...config.routes, code } };
    assert.deepEqual(chain(decide([metered, far, extra, claudePlan()], { allowPayg: true, config: custom })), ['claude-plan', 'copilot', 'grant', 'metered'], JSON.stringify(code));
  }
});

test('metered money with an expiry that is not close is still metered money', () => {
  const metered = (expiresIn) => ({ ...credits('metered', 50, expiresIn), kind: 'payg' });
  const order = (pools, input) => chain(decide(pools, { allowPayg: true, ...input }));
  assert.deepEqual(order([metered(20 * DAY), credits('grant', 50, 60 * DAY), claudePlan(), deepseek()]), ['claude-plan', 'grant', 'deepseek', 'metered']);
  assert.deepEqual(order([metered(20 * DAY), credits('grant', 50, 60 * DAY), claudePlan(100)]), ['grant', 'metered']);
  assert.deepEqual(order([metered(5 * DAY), credits('grant', 50, 10 * DAY), claudePlan()], complex), ['claude-plan', 'grant', 'metered']);
});

test('credits without an end date do not push waiting credits behind metered money', () => {
  const extra = credits('codex-credits', 40, undefined, { provider: 'codex' });
  const far = credits('grant', 50, 20 * DAY);
  const order = (...pools) => chain(decide(pools, { allowPayg: true }));
  assert.deepEqual(order(claudePlan(100), codex(100), extra, deepseek(), far), ['grant', 'deepseek', 'codex-credits']);
  assert.deepEqual(order(claudePlan(), extra, deepseek(), far), ['claude-plan', 'grant', 'deepseek', 'codex-credits']);
});

test('a plan with an end date is still a plan: credits that wait stay behind it', () => {
  const dated = (days) => pool('my-plan', { command: 'runner {task}', expiresAt: at(days * DAY), meters: [{ id: 'balance', remaining: 400, unit: 'requests' }] });
  assert.deepEqual(chain(decide([credits('weak', 25, 5 * DAY), dated(60)], complex)), ['my-plan', 'weak']);
  assert.deepEqual(chain(decide([credits('far', 25, 20 * DAY), dated(60)])), ['my-plan', 'far']);
  assert.doesNotMatch(whyNext(decide([claudePlan(), dated(60)]), 'my-plan'), /does not go first|complex/);
  assert.deepEqual(chain(decide([claudePlan(), dated(5)], complex)), ['my-plan', 'claude-plan'], 'and what is left of it goes first at the end');
  const routed = resolveConfig({ routes: { code: ['deepseek'] } });
  assert.deepEqual(chain(decide([dated(60), deepseek()], { config: routed, allowPayg: true })), ['deepseek', 'my-plan']);
});

test('waiting credits stay behind credits the route names; the smallest usable balance counts', () => {
  const routed = resolveConfig({ routes: { code: ['claude-plan', 'mine'] }, thresholds: { minCreditBalance: 5 } });
  assert.deepEqual(chain(decide([credits('far', 50, 20 * DAY), credits('mine', 50), claudePlan()], { config: routed })), ['claude-plan', 'mine', 'far']);
  assert.deepEqual(chain(decide([claudePlan(), credits('low', 5, 5 * DAY)], { config: routed })), ['low', 'claude-plan']);
  assert.deepEqual(chain(decide([claudePlan(), credits('other', 50, 5 * DAY, { provider: 'gemini' })], complex)), ['claude-plan', 'other']);
});

test('pools the route does not name: plans, credits, pay as you go; also when their quota is unknown', () => {
  const blind = (id, kind, extra = {}) => pool(id, { kind, command: 'runner {task}', ...extra });
  const unknown = [blind('metered', 'payg'), blind('grant', 'credits', { expiresAt: at(5 * DAY) }), blind('my-plan', 'subscription')];
  assert.deepEqual(chain(decide(unknown, { allowPayg: true })), ['my-plan', 'grant', 'metered']);
  const routed = resolveConfig({ routes: { code: ['metered', 'my-plan'] } });
  assert.deepEqual(chain(decide(unknown, { allowPayg: true, config: routed })), ['metered', 'my-plan', 'grant']);
});

test('unnamed pools go by kind, not by how much is left', () => {
  const left = (id, kind, usedPercent) => pool(id, { kind, command: 'runner {task}', meters: [meter('m', 'P7D', usedPercent, 3 * DAY)] });
  const pools = [left('metered', 'payg', 1), left('grant', 'credits', 20), left('my-plan', 'subscription', 40)];
  assert.deepEqual(chain(decide(pools, { allowPayg: true })), ['my-plan', 'grant', 'metered']);
});

test('credits with an end date but no known balance wait too: ahead of metered pools and undated credits', () => {
  const blind = (id, extra) => pool(id, { kind: 'credits', command: 'runner {task}', ...extra });
  const metered = pool('deepseek', { kind: 'payg' });
  const unknown = [metered, blind('undated'), blind('grant', { expiresAt: at(48 * DAY) })];
  assert.deepEqual(chain(decide(unknown, { allowPayg: true })), ['grant', 'deepseek', 'undated']);
});

test('without a plan that has room, waiting credits keep to the @expiring slot', () => {
  const pools = [claudePlan(100), codex(100), deepseek(), credits('grant', 50, 60 * DAY)];
  assert.deepEqual(chain(decide(pools, { type: 'bulk', allowPayg: true })), ['deepseek', 'grant']);
});

test('a pool marked too weak keeps its real reason, and no advice leads to a dead end', () => {
  const full = [claudePlan(100), codex(100)];
  const weak = (balance, expiresIn, fields) => credits('grant', balance, expiresIn, { complexTasks: false, ...fields });
  for (const [entry, why] of [[weak(50, -DAY), /^exhausted: expired$/], [weak(0, 5 * DAY), /^exhausted: /], [weak(1, 5 * DAY), /below the minimum of 2$/]]) {
    const decision = decide([...full, entry], complex);
    assert.match(decision.skipped.find((s) => s.poolId === 'grant').why, why);
    assert.doesNotMatch(decision.recommendation, /--pool grant/);
  }
  for (const fields of [{ kind: 'payg' }, { kind: 'reserve', reserve: true }]) {
    assert.doesNotMatch(decide([...full, weak(50, 5 * DAY, fields)], complex).recommendation, /--allow-/);
    assert.match(decide([...full, weak(50, 5 * DAY, fields)]).recommendation, /--allow-/, 'a normal task may');
  }
  const blind = pool('blind', { complexTasks: false, probe: { ok: false, error: 'x' } });
  assert.equal(decide([blind], complex).chosen, null, 'not even as a last resort');
});

test('complexTasks comes from the config file and must be true or false', () => {
  const entry = { id: 'grant', provider: 'manual', balance: 50, unit: 'USD', expiresAt: new Date(at(5 * DAY)).toISOString(), canRun: ['code'] };
  assert.equal(manualPool({ ...entry, complexTasks: false }, NOW).complexTasks, false);
  assert.equal(manualPool({ ...entry, complexTasks: true }, NOW).complexTasks, true);
  assert.equal('complexTasks' in manualPool(entry, NOW), false);
  assert.equal(resolveConfig({ pools: [{ ...entry, complexTasks: true }] }).pools[0].complexTasks, true);
  for (const value of ['yes', 1, null]) {
    assert.throws(() => resolveConfig({ pools: [{ ...entry, complexTasks: value }] }), (error) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /complexTasks/);
      return true;
    });
  }
});
