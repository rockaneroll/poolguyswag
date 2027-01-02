import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveStatus } from '../src/model.mjs';
import { COPILOT_API_PATH, mapCopilotUser, probeCopilot } from '../src/probes/copilot.mjs';
import { renderBudget } from '../src/render.mjs';
import { renderStatusline } from '../src/statusline.mjs';
import { NOW, NOW_MS, fakeKey, sealedDeps, spawnPrinting } from './helpers.mjs';

// Contracts:
//   probeCopilot({ deps })                    -> Promise<Pool[]> (an array `[pool]`)
//   mapCopilotUser(json, now)                 -> Pool[] (an array `[pool]`)
//   spawnPrinting({ stdout, stderr, code })   -> mock spawn function
//
// Assumed helper contracts:
//   sealedDeps(overrides)                     -> deps with no live network; accepts { spawn, env }
//   fakeKey(prefix)                           -> fake secret string
//   NOW                                       -> fixed clock value
//
// Assumptions not covered by the contracts above (adjust if the Pool shape differs):
//   - a skipped probe is reported on the pool itself as `pool.skipped`
//   - an unexpected error still resolves to `[pool]`, with a state other than 'available'

const spawnMissing = () => {
  throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
};

const userWith = (premium) => ({
  copilot_plan: 'pro',
  quota_reset_date: '2027-01-01T00:00:00Z',
  quota_snapshots: { premium_interactions: premium },
});

const run = (spawn, env = {}, which = (n) => (n === 'gh' ? '/opt/fake/bin/gh' : null)) => probeCopilot({ deps: sealedDeps({ spawn, env, which }) });

test('malformed gh api JSON is reported without echoing the payload', async () => {
  const [pool] = await run(spawnPrinting({ stdout: '{"token":"river-CALM927164', stderr: '', code: 0 }));
  const text = JSON.stringify(pool);
  assert.ok(text.includes('invalid JSON from gh api'));
  assert.ok(!text.includes('river-CALM'));
});

const onlyPool = (pools) => {
  assert.ok(Array.isArray(pools), 'expected an array of pools');
  assert.equal(pools.length, 1);
  return pools[0];
};

test('gh missing on PATH is skipped as not installed', async () => {
  const pool = onlyPool(await run(spawnMissing, {}, () => null));
  assert.equal(pool.probe.skipped, 'not installed');
});

test('gh not logged in is skipped as not configured', async () => {
  const spawn = spawnPrinting({
    stdout: '',
    stderr: 'You are not logged into any GitHub hosts. Run gh auth login to authenticate.',
    code: 1,
  });
  const pool = onlyPool(await run(spawn));
  assert.equal(pool.probe.skipped, 'not configured');
});

test('HTTP 403 maps to an unavailable pool', async () => {
  const spawn = spawnPrinting({
    stdout: '',
    stderr: 'gh: Forbidden (HTTP 403: Forbidden)',
    code: 1,
  });
  const pool = onlyPool(await run(spawn));
  assert.equal(pool.state, 'unavailable');
  assert.match(pool.note, /unavailable/i);
});

test('valid response maps the premium meter and calls gh api', async () => {
  const user = userWith({ entitlement: 300, remaining: 180, percent_remaining: 60 });
  const inner = spawnPrinting({ stdout: JSON.stringify(user), stderr: '', code: 0 });
  const calls = [];
  const spawn = (...args) => {
    calls.push(args.slice(0, 2));
    return inner(...args);
  };

  const pool = onlyPool(await run(spawn));

  assert.equal(pool.id, 'copilot');
  assert.equal(pool.state, 'available');
  assert.equal(pool.meters.length, 1);
  const [meter] = pool.meters;
  assert.equal(meter.id, 'premium');
  assert.equal(meter.usedPercent, 40);
  assert.equal(meter.limit, 300);
  assert.equal(meter.remaining, 180);
  assert.equal(meter.resetsAt, '2027-01-01T00:00:00.000Z');
  assert.deepEqual(calls, [['gh', ['api', COPILOT_API_PATH]]]);
});

test('unlimited and exhausted snapshots map to the right states', () => {
  const unlimited = onlyPool(mapCopilotUser(userWith({ unlimited: true }), NOW));
  assert.equal(unlimited.state, 'available');
  assert.deepEqual(unlimited.meters, []);
  assert.match(unlimited.note, /unlimited/i);

  const exhausted = onlyPool(
    mapCopilotUser(userWith({ entitlement: 300, remaining: 0, percent_remaining: 0 }), NOW),
  );
  assert.equal(exhausted.state, 'exhausted');
});

test('the percentage comes from the counts, which are not rounded', () => {
  const used = (premium) => onlyPool(mapCopilotUser(userWith(premium), NOW)).meters[0].usedPercent;
  assert.equal(used({ entitlement: 1500, remaining: 1493, percent_remaining: 99 }), 0.4667);
  assert.equal(used({ entitlement: 5000, remaining: 4899.67 }), 2.0066);
  assert.equal(used({ entitlement: 300, remaining: -12, percent_remaining: 0 }), 100);
  assert.equal(used({ entitlement: 300, percent_remaining: 60 }), 40);
});

test('usage is counted in AI credits when GitHub bills the account that way', () => {
  const counts = { entitlement: 1500, remaining: 1200, percent_remaining: 80 };
  const unitOf = (user) => onlyPool(mapCopilotUser(user, NOW)).meters.map((m) => [m.id, m.label, m.unit, m.used, m.remaining]);
  const credits = [['premium', 'AI credits', 'credits', 300, 1200]];
  const requests = [['premium', 'Premium requests', 'requests', 300, 1200]];
  assert.deepEqual(unitOf({ ...userWith(counts), token_based_billing: true }), credits);
  assert.deepEqual(unitOf(userWith({ ...counts, token_based_billing: true })), credits);
  assert.deepEqual(unitOf(userWith(counts)), requests);
  assert.deepEqual(unitOf({ ...userWith(counts), token_based_billing: false }), requests);
  assert.deepEqual(unitOf({ ...userWith(counts), token_based_billing: 'true' }), requests, 'only a real boolean counts');

  const none = onlyPool(mapCopilotUser({ ...userWith({ entitlement: 0, remaining: 0 }), token_based_billing: true }, NOW));
  assert.equal(none.state, 'unavailable');
  assert.match(none.note, /no premium allowance reported/);
  assert.doesNotMatch(none.note, /requests/);
});

test('an answer without quota snapshots names the plan and shows no numbers', () => {
  const legacy = onlyPool(mapCopilotUser({ copilot_plan: 'individual' }, NOW));
  const credits = onlyPool(mapCopilotUser({ copilot_plan: 'individual', token_based_billing: true }, NOW));
  for (const pool of [legacy, credits]) {
    assert.deepEqual([pool.probe.ok, pool.state, pool.meters, pool.note], [true, 'available', [], 'plan: individual']);
  }
});

test('a plan with no premium requests is unavailable, not used up', () => {
  const none = { entitlement: 0, remaining: 0, percent_remaining: 0, has_quota: false, unlimited: false };
  for (const premium of [none, { entitlement: 0, remaining: 0 }, { entitlement: 0, percent_remaining: 100 }]) {
    const pool = onlyPool(mapCopilotUser(userWith(premium), NOW));
    assert.equal(pool.probe.ok, true);
    assert.equal(pool.state, 'unavailable');
    assert.deepEqual(pool.meters, [], 'no percentage is made up for a quota of zero');
    assert.match(pool.note, /no premium requests/);
    assert.equal(deriveStatus(pool, { now: NOW }), 'UNKNOWN');
    assert.doesNotMatch(renderBudget([pool], { now: NOW }), /EXHAUSTED|100%/);

    const codex = {
      id: 'codex', label: 'Codex', provider: 'codex', kind: 'subscription', source: 'live', probe: { ok: true },
      canRun: ['code'], meters: [{ id: 'primary', window: 'P7D', usedPercent: 72 }],
    };
    const line = renderStatusline({ pools: [pool, codex], now: NOW_MS });
    assert.match(line, /Codex 7d 72% used/);
    assert.doesNotMatch(line, /Copilot/);
  }

  const topUp = onlyPool(mapCopilotUser(userWith({ entitlement: 0, remaining: 25, percent_remaining: 0 }), NOW));
  assert.equal(topUp.state, 'available', 'requests left without an entitlement still count');
  assert.equal(topUp.meters[0].remaining, 25);
  assert.equal('usedPercent' in topUp.meters[0], false, 'a share of zero is not a percentage');
});

test('unexpected errors fail the probe and redact secrets', async () => {
  const secret = fakeKey('ghp_');
  const spawn = spawnPrinting({
    stdout: '',
    stderr: `unexpected failure: token ${secret} was rejected by upstream`,
    code: 1,
  });

  const pools = await run(spawn, { GH_TOKEN: secret });

  const pool = onlyPool(pools);
  assert.notEqual(pool.state, 'available');
  const serialized = JSON.stringify(pools);
  assert.ok(!serialized.includes(secret), 'secret must never appear in probe output');
});

test('without the standalone copilot CLI the pool stays visible but is not routed', async () => {
  const body = JSON.stringify(userWith({ entitlement: 300, remaining: 180, percent_remaining: 60 }));
  const which = (names) => (n) => (names.includes(n) ? '/opt/fake/bin/' + n : null);
  const depsFor = (names) => sealedDeps({ spawn: spawnPrinting({ stdout: body }), which: which(names) });

  const facts = (probe) => {
    const pool = onlyPool(probe);
    const notes = [pool.note, probe.note, ...(pool.notes ?? []), ...(probe.notes ?? [])]
      .filter(Boolean)
      .join('\n');
    return { canRun: pool.canRun ?? probe.canRun, note: notes };
  };

  const ghOnly = await probeCopilot({ deps: depsFor(['gh']) });
  assert.equal(onlyPool(ghOnly).probe.ok, true);
  const ghOnlyFacts = facts(ghOnly);
  assert.deepEqual(ghOnlyFacts.canRun, []);
  assert.match(ghOnlyFacts.note, /copilot CLI not found/);

  const both = await probeCopilot({ deps: depsFor(['gh', 'copilot']) });
  assert.equal(onlyPool(both).probe.ok, true);
  const bothFacts = facts(both);
  assert.ok(Array.isArray(bothFacts.canRun));
  assert.ok(bothFacts.canRun.length > 0, 'copilot CLI on PATH should make the pool routable');

  const config = { commands: { copilot: 'my-runner {task}' } };
  const custom = await probeCopilot({ deps: depsFor(['gh']), config });
  assert.equal(onlyPool(custom).probe.ok, true);
  const customFacts = facts(custom);
  assert.ok(Array.isArray(customFacts.canRun));
  assert.ok(customFacts.canRun.length > 0, 'a configured copilot command should make the pool routable');
});
