// DeepSeek balance probe, manual (config) pools, and the probe orchestration.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { describeExpiry } from '../src/format.mjs';
import { deriveStatus } from '../src/model.mjs';
import { DEEPSEEK_BALANCE_URL, mapDeepseekBalance, probeDeepseek } from '../src/probes/deepseek.mjs';
import { collectPools } from '../src/probes/index.mjs';
import { manualPool } from '../src/probes/manual.mjs';
import { renderBudget } from '../src/render.mjs';
import { DAY, NOW, at, fakeFetch, fakeKey, fixture, forbidden, sealedDeps, spawnCodexServer, spawnPrinting } from './helpers.mjs';

const balances = fixture('deepseek-balance');
const probe = (fetch, env, timeoutMs) => probeDeepseek({ deps: sealedDeps({ fetch, env }), timeoutMs });

test('balance: decimal strings become main-unit numbers in the reported currency', () => {
  const [pool, ...rest] = mapDeepseekBalance(balances.available, NOW);
  assert.equal(rest.length, 0);
  assert.deepEqual([pool.id, pool.kind, pool.state], ['deepseek', 'payg', 'available']);
  assert.deepEqual(pool.meters, [{ id: 'balance', label: 'Balance', remaining: 150, unit: 'CNY' }]);
  assert.equal(deriveStatus(pool, { now: NOW }), 'CALM');
});

test('several currencies give one meter each; an empty balance is EXHAUSTED', () => {
  const [multi] = mapDeepseekBalance(balances.multiCurrency, NOW);
  assert.deepEqual(multi.meters.map((m) => [m.id, m.remaining, m.unit]), [['balance_cny', 12.3, 'CNY'], ['balance_usd', 4.5, 'USD']]);
  const [empty] = mapDeepseekBalance(balances.insufficient, NOW);
  assert.equal(empty.state, 'exhausted');
  assert.equal(deriveStatus(empty, { now: NOW }), 'EXHAUSTED');
});

/** A balance body with one balance_infos entry per `[currency, total]` pair. */
const balanceBody = (...totals) => ({
  is_available: totals.some(([, total]) => Number(total) > 0),
  balance_infos: totals.map(([currency, total]) => ({ currency, total_balance: total, granted_balance: '0.00', topped_up_balance: total })),
});

test('a zero balance next to a funded currency is dropped: only the funded row is left', () => {
  const funded = [{ id: 'balance', label: 'Balance', remaining: 150.5, unit: 'CNY' }];
  const [pool, ...rest] = mapDeepseekBalance(balanceBody(['CNY', '150.50'], ['USD', '0.00']), NOW);
  assert.equal(rest.length, 0);
  assert.deepEqual(pool.meters, funded, 'one row left, so it is named like a single currency');
  assert.deepEqual([pool.state, deriveStatus(pool, { now: NOW })], ['available', 'CALM']);
  assert.deepEqual(mapDeepseekBalance(balanceBody(['USD', '0.00'], ['CNY', '150.50']), NOW)[0].meters, funded, 'whatever the order');

  const text = renderBudget([pool], { now: NOW });
  assert.match(text, /DeepSeek\s+balance\s+—\s+CN¥150\.50\s+—\s+CALM/);
  assert.doesNotMatch(text, /\$0\.00/);

  const [three] = mapDeepseekBalance(balanceBody(['CNY', '12.30'], ['EUR', '0'], ['USD', '4.50']), NOW);
  assert.deepEqual(three.meters.map((m) => [m.id, m.label, m.remaining]), [['balance_cny', 'Balance (CNY)', 12.3], ['balance_usd', 'Balance (USD)', 4.5]]);
});

test('when every currency is at zero the rows are kept, so the empty balance is shown', () => {
  const [pool] = mapDeepseekBalance(balanceBody(['CNY', '0.00'], ['USD', '0.00']), NOW);
  assert.deepEqual(pool.meters, [
    { id: 'balance_cny', label: 'Balance (CNY)', remaining: 0, unit: 'CNY' },
    { id: 'balance_usd', label: 'Balance (USD)', remaining: 0, unit: 'USD' },
  ]);
  assert.deepEqual([pool.state, deriveStatus(pool, { now: NOW })], ['exhausted', 'EXHAUSTED']);
  assert.match(renderBudget([pool], { now: NOW }), /CN¥0\.00[^]*\$0\.00/);
});

test('a single currency is unchanged, funded or empty', () => {
  assert.deepEqual(mapDeepseekBalance(balances.available, NOW)[0].meters, [{ id: 'balance', label: 'Balance', remaining: 150, unit: 'CNY' }]);
  assert.deepEqual(mapDeepseekBalance(balances.insufficient, NOW)[0].meters, [{ id: 'balance', label: 'Balance', remaining: 0, unit: 'USD' }]);
  assert.deepEqual(mapDeepseekBalance(balanceBody(['CNY', '150.50']), NOW)[0].meters, [{ id: 'balance', label: 'Balance', remaining: 150.5, unit: 'CNY' }]);
});

test('a body that is not a balance fails the probe; a unit is never guessed', () => {
  const [bad] = mapDeepseekBalance(balances.malformed, NOW);
  assert.deepEqual(bad.probe, { ok: false, error: 'unrecognized balance response' });
  const [noUnit] = mapDeepseekBalance({ balance_infos: [{ total_balance: '3' }] }, NOW);
  assert.deepEqual(noUnit.meters, [{ id: 'balance', label: 'Balance', remaining: 3 }]);
  assert.equal('state' in noUnit, false);
});

test('without DEEPSEEK_API_KEY the pool is "not configured" and no request is made', async () => {
  for (const env of [{}, { DEEPSEEK_API_KEY: '' }, { DEEPSEEK_API_KEY: '   ' }]) {
    const [pool] = await probe(forbidden('use the network'), env);
    assert.deepEqual(pool.probe, { ok: false, skipped: 'not configured' });
    assert.deepEqual(pool.meters, []);
  }
});

test('with a key: one GET to the balance endpoint, key only in the Authorization header', async () => {
  const key = fakeKey();
  const fetch = fakeFetch(balances.available);
  const [pool] = await probe(fetch, { DEEPSEEK_API_KEY: key });
  assert.equal(pool.meters[0].remaining, 150);
  assert.equal(fetch.calls.length, 1);
  const [{ url, init }] = fetch.calls;
  assert.equal(url, 'https://api.deepseek.com/user/balance');
  assert.equal(url, DEEPSEEK_BALANCE_URL);
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.Authorization, `Bearer ${key}`);
  assert.equal(JSON.stringify(pool).includes(key), false);
});

test('failures are reported without the key', async () => {
  const key = fakeKey();
  const env = { DEEPSEEK_API_KEY: key };
  const [denied] = await probe(fakeFetch({}, { status: 401 }), env);
  assert.deepEqual(denied.probe, { ok: false, error: 'DeepSeek balance request failed: HTTP 401' });

  const leaky = new Error(`request with Authorization: Bearer ${key} failed`, { cause: { code: 'ENOTFOUND' } });
  const [failed] = await probe(fakeFetch(null, { reject: leaky }), env);
  assert.equal(failed.probe.ok, false);
  assert.match(failed.probe.error, /<redacted>.*ENOTFOUND/);
  assert.equal(failed.probe.error.includes(key), false);

  const [slow] = await probe(() => new Promise(() => {}), env, 25);
  assert.equal(slow.probe.error, 'DeepSeek balance request timed out');
});

const apiCredits = { id: 'claude-api', label: 'Claude API credits', provider: 'claude', kind: 'credits', balance: 80.1, granted: 100, unit: 'USD', expiresAt: at(13 * DAY) };

test('manual pool: balance and grant as given, usedPercent only from both', () => {
  const pool = manualPool(apiCredits, NOW);
  assert.deepEqual(pool.meters, [{ id: 'balance', label: 'Balance', usedPercent: 19.9, limit: 100, remaining: 80.1, unit: 'USD' }]);
  assert.deepEqual([pool.source, pool.kind, pool.expiresAt], ['config', 'credits', at(13 * DAY)]);
  assert.deepEqual(pool.canRun, ['code', 'review', 'research', 'bulk']);

  assert.deepEqual(manualPool({ id: 'x', balance: 12 }, NOW).meters, [{ id: 'balance', label: 'Balance', remaining: 12 }]);
  assert.deepEqual(manualPool({ id: 'x', granted: 50, unit: 'USD' }, NOW).meters, [{ id: 'balance', label: 'Balance', limit: 50, unit: 'USD' }]);
  assert.deepEqual(manualPool({ id: 'x' }, NOW).meters, [], 'no numbers given: no meter is invented');
});

test('manual pool: expiry countdown and badges', () => {
  const badge = (entry) => deriveStatus(manualPool(entry, NOW), { now: NOW });
  assert.equal(describeExpiry(manualPool(apiCredits, NOW), NOW), 'expires in 13d');
  assert.equal(badge(apiCredits), 'EXPIRING');
  assert.equal(badge({ ...apiCredits, expiresAt: at(40 * DAY) }), 'CALM');
  assert.equal(badge({ ...apiCredits, expiresAt: at(-DAY) }), 'EXHAUSTED');
  assert.equal(describeExpiry(manualPool({ ...apiCredits, expiresAt: at(-DAY) }, NOW), NOW), 'expired');
  assert.equal(badge({ ...apiCredits, balance: 0 }), 'EXHAUSTED');
  assert.equal(badge({ id: 'x' }), 'UNKNOWN');
});

test('collectPools: probes run side by side; one failing never hides the others', async () => {
  const key = fakeKey();
  const usage = fixture('claude-usage');
  const rpc = fixture('codex-ratelimits');
  const codexSpawn = spawnCodexServer({ 1: rpc.initialize, 2: rpc.weeklyOnly });
  const claudeSpawn = spawnPrinting({ stdout: JSON.stringify(usage.unrecognized.stdout) });
  const deps = sealedDeps({
    which: (name) => `/opt/fake/bin/${name}`,
    spawn: (command, ...rest) => (command === 'claude' ? claudeSpawn : codexSpawn)(command, ...rest),
    fetch: fakeFetch(balances.available),
    env: { DEEPSEEK_API_KEY: key },
  });
  const config = resolveConfig({ probes: { openrouter: false, copilot: false, gemini: false, cursor: false }, pools: [apiCredits] });
  const pools = await collectPools({ config, deps });
  assert.deepEqual(pools.map((p) => [p.id, p.probe.ok]), [['claude-plan', false], ['codex', true], ['deepseek', true], ['claude-api', true]]);
  assert.deepEqual(pools.map((p) => p.command), ['claude -p {task}', 'codex exec {task}', 'aider --model deepseek --message {task}', 'claude -p {task}']);
  assert.equal(JSON.stringify(pools).includes(key), false);
});

test('collectPools: probes can be switched off; --demo probes nothing at all', async () => {
  const off = resolveConfig({ probes: { claude: false, codex: false, deepseek: false, openrouter: false, copilot: false, gemini: false, cursor: false }, pools: [apiCredits] });
  const everythingThrows = sealedDeps({ which: forbidden('look up a CLI') });
  assert.deepEqual((await collectPools({ config: off, deps: everythingThrows })).map((p) => p.id), ['claude-api']);

  const demo = await collectPools({ demo: true, deps: { ...everythingThrows, env: { DEEPSEEK_API_KEY: fakeKey() } } });
  assert.deepEqual(demo.map((p) => p.id), ['claude-plan', 'codex', 'deepseek', 'claude-api']);
  assert.ok(demo.every((p) => p.source === 'demo'));
});
