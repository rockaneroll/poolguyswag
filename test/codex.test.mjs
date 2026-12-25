// Codex probe: the rate-limit mapper and the JSON-RPC exchange with a fake app-server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveStatus } from '../src/model.mjs';
import { mapCodexRateLimits, probeCodex } from '../src/probes/codex.mjs';
import { NOW, fixture, sealedDeps, spawnCodexServer } from './helpers.mjs';

const rpc = fixture('codex-ratelimits');
const map = (name) => mapCodexRateLimits(rpc[name].result, rpc.now);
const byId = (pools, id) => pools.find((p) => p.id === id);
const installed = { which: (name) => `/opt/fake/bin/${name}` };
const probe = (spawn, timeoutMs) => probeCodex({ deps: sealedDeps({ ...installed, spawn }), timeoutMs });

test('rateLimitsByLimitId.codex wins over the top-level rateLimits', () => {
  const pools = map('full');
  assert.deepEqual(pools.map((p) => p.id), ['codex', 'codex-other', 'codex-credits', 'codex-reset-credits']);
  const main = byId(pools, 'codex');
  assert.equal(main.label, 'Codex Plus');
  assert.deepEqual(main.meters, [
    { id: 'primary', label: '5-hour limit', window: 'PT5H', usedPercent: 12, resetsAt: '2026-12-13T18:40:00.000Z' },
    { id: 'secondary', label: 'Weekly limit', window: 'P7D', usedPercent: 20, resetsAt: '2026-12-18T17:00:00.000Z' },
  ]);
  assert.ok(main.canRun.includes('image'));
});

test('other limit buckets become informational pools', () => {
  const other = byId(map('full'), 'codex-other');
  assert.equal(other.label, 'Other models');
  assert.deepEqual(other.canRun, []);
  assert.deepEqual(other.meters.map((m) => [m.id, m.window, m.usedPercent]), [['primary', 'P7D', 3]]);
});

test('credits: the decimal-string balance becomes `remaining` in "credits"', () => {
  const credits = byId(map('full'), 'codex-credits');
  assert.equal(credits.kind, 'credits');
  assert.equal(credits.state, 'available');
  assert.deepEqual(credits.meters, [{ id: 'balance', label: 'Balance', remaining: 120, unit: 'credits' }]);
});

test('reset credits are a reserve pool expiring with the earliest live credit', () => {
  const reserve = byId(map('full'), 'codex-reset-credits');
  assert.equal(reserve.kind, 'reserve');
  assert.equal(reserve.reserve, true);
  assert.deepEqual(reserve.meters, [{ id: 'balance', label: 'Resets available', remaining: 1, unit: 'resets' }]);
  assert.equal(reserve.expiresAt, '2026-12-26T15:00:00.000Z', 'the already-used credit (expiring sooner) is ignored');
  assert.equal(deriveStatus(reserve, { now: rpc.now }), 'EXPIRING');
});

test('window lengths come from the server: a primary window can be weekly', () => {
  const pools = map('weeklyOnly');
  assert.deepEqual(pools.map((p) => p.id), ['codex'], 'no credits and no reset credits: those pools are omitted');
  assert.equal(pools[0].label, 'Codex');
  assert.deepEqual(pools[0].meters, [{ id: 'primary', label: 'Weekly limit', window: 'P7D', usedPercent: 63, resetsAt: '2026-12-18T17:00:00.000Z' }]);
});

test('odd window lengths stay in minutes; 100% is EXHAUSTED', () => {
  const [main, ...rest] = map('exhausted');
  assert.equal(rest.length, 0);
  assert.equal(main.label, 'Codex Pro');
  assert.deepEqual(main.meters.map((m) => [m.window, m.usedPercent]), [['PT5H', 100], ['PT90M', 48.5]]);
  assert.equal(deriveStatus(main, { now: rpc.now }), 'EXHAUSTED');
});

test('unlimited credits: available, with no balance meter', () => {
  const credits = byId(map('unlimitedCredits'), 'codex-credits');
  assert.deepEqual(credits.meters, []);
  assert.equal(credits.state, 'available');
  assert.equal(deriveStatus(credits, { now: rpc.now }), 'CALM');
});

test('values the server did not report stay absent', () => {
  const [main] = mapCodexRateLimits({ rateLimits: { primary: { usedPercent: 40 }, secondary: { windowDurationMins: 10080 } } }, NOW);
  assert.deepEqual(main.meters, [
    { id: 'primary', label: 'Primary', usedPercent: 40 },
    { id: 'secondary', label: 'Weekly limit', window: 'P7D' },
  ]);
  const [delayed] = mapCodexRateLimits({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsInSeconds: 3600 } } }, NOW);
  assert.equal(delayed.meters[0].resetsAt, '2026-12-13T16:00:00.000Z', 'a delay is added to the time of the read');
});

test('an unrecognized result fails the probe', () => {
  for (const result of [rpc.unrecognized.result, undefined, null, { rateLimits: 'nope' }]) {
    const pools = mapCodexRateLimits(result, rpc.now);
    assert.deepEqual(pools.map((p) => [p.id, p.probe]), [['codex', { ok: false, error: 'unrecognized rate-limit response' }]]);
  }
});

test('probe speaks the read-only JSON-RPC exchange, then stops the server', async () => {
  const noise = ['starting app-server…', JSON.stringify({ method: 'account/rateLimits/updated', params: {} })];
  const spawn = spawnCodexServer({ 1: rpc.initialize, 2: rpc.full }, { noise });
  const pools = await probe(spawn);
  assert.deepEqual(pools.map((p) => p.id), ['codex', 'codex-other', 'codex-credits', 'codex-reset-credits']);

  const [{ command, args, child }] = spawn.calls;
  assert.equal(spawn.calls.length, 1);
  assert.deepEqual([command, args], ['codex', ['app-server']]);
  assert.deepEqual(spawn.sent, [
    { id: 1, method: 'initialize', params: { clientInfo: { name: 'poolguyswag', version: '0.2.0' } } },
    { method: 'initialized' },
    { id: 2, method: 'account/rateLimits/read' },
  ]);
  assert.ok(child.signals.length >= 1, 'the server is stopped once the answer is in');
});

test('probe never sends anything that could consume a reset credit', async () => {
  const spawn = spawnCodexServer({ 1: rpc.initialize, 2: rpc.full });
  await probe(spawn);
  const methods = spawn.sent.map((message) => message.method);
  assert.deepEqual(methods, ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.equal(methods.some((method) => /consume|redeem|apply|use/i.test(method)), false);
});

test('a missing CLI is "not installed": no spawn', async () => {
  const [main] = await probeCodex({ deps: sealedDeps() });
  assert.deepEqual(main.probe, { ok: false, skipped: 'not installed' });
});

test('JSON-RPC errors and early exits become a failed pool', async () => {
  const [denied] = await probe(spawnCodexServer({ 1: rpc.initialize, 2: rpc.rpcError }));
  assert.match(denied.probe.error, /codex rate-limit read failed: Not signed in/);

  const [refused] = await probe(spawnCodexServer({ 1: { id: 1, error: { message: 'unsupported client' } } }));
  assert.match(refused.probe.error, /codex initialize failed: unsupported client/);

  const dying = spawnCodexServer({});
  const pending = probe(dying);
  setImmediate(() => dying.calls[0].child.emit('close', 2, null));
  assert.match((await pending)[0].probe.error, /exited early \(code 2\)/);
});

test('a silent server is killed hard at the timeout', async () => {
  const spawn = spawnCodexServer({ 1: rpc.initialize });
  const [main] = await probe(spawn, 25);
  assert.match(main.probe.error, /timed out after/);
  assert.deepEqual(spawn.calls[0].child.signals, ['SIGKILL']);
});
