// ACP "Quotas and Limits" (Draft) snapshot: shape, enums, omissions, _meta.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toAcp, toAcpJsonRpc } from '../src/acp.mjs';
import { demoPools } from '../src/demo.mjs';
import { DAY, NOW, at, claudePlan, credits, meter, pool, resetCredits } from './helpers.mjs';

const POOL_KEYS = ['poolId', 'label', 'description', 'url', 'state', 'meters', '_meta'];
const METER_KEYS = ['meterId', 'label', 'usedPercent', 'used', 'limit', 'remaining', 'unit', 'window', 'resetsAt', 'status', '_meta'];
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const snapshotOf = (pools, options) => toAcp(pools, { now: NOW, ...options });
const only = (p, options) => snapshotOf([p], options).pools[0];
const demo = snapshotOf(demoPools(NOW));
const demoPool = (id) => demo.pools.find((p) => p.poolId === id);
const combined = snapshotOf([resetCredits(), credits('api', 80, 13 * DAY)]);

test('snapshot is exactly { pools, _meta }: no timestamp outside _meta', () => {
  assert.deepEqual(Object.keys(demo), ['pools', '_meta']);
  assert.deepEqual(demo._meta, {
    poolguyswag: {
      version: '0.2.0',
      spec: 'ACP RFD Quotas and Limits (Draft, unstable)',
      specUrl: 'https://agentclientprotocol.com/rfds/quotas-and-limits',
      generatedAt: '2026-12-13T15:00:00.000Z',
    },
  });
  assert.deepEqual(snapshotOf([]).pools, [], 'an empty snapshot is valid');
});

test('every pool and meter uses only RFD fields with valid values', () => {
  const ids = demo.pools.map((p) => p.poolId);
  assert.equal(new Set(ids).size, ids.length, 'poolId is unique within the snapshot');
  for (const p of [...demo.pools, ...combined.pools]) {
    assert.deepEqual(Object.keys(p).filter((key) => !POOL_KEYS.includes(key)), [], p.poolId);
    assert.ok(Array.isArray(p.meters));
    if ('state' in p) assert.ok(['available', 'exhausted', 'unavailable'].includes(p.state));
    if ('url' in p) assert.match(p.url, /^https:\/\//);
    for (const m of p.meters) {
      assert.deepEqual(Object.keys(m).filter((key) => !METER_KEYS.includes(key)), [], `${p.poolId}/${m.meterId}`);
      if ('status' in m) assert.ok(['ok', 'warning', 'exceeded'].includes(m.status));
      if ('window' in m) assert.match(m.window, /^P(\d+D|T\d+[HM])$/);
      if ('resetsAt' in m) assert.match(m.resetsAt, RFC3339);
      if ('unit' in m) assert.match(m.unit, /^([A-Z]{3}|[a-z][a-z0-9_-]*)$/);
    }
  }
});

test('nothing unknown is sent: no null, no undefined, no made-up zero', () => {
  const text = JSON.stringify(demo);
  assert.equal(text.includes('null'), false);
  assert.deepEqual(JSON.parse(text), demo, 'no undefined values hide in the object');
  const codexCredits = only(pool('codex-credits', { kind: 'credits', meters: [{ id: 'balance', label: 'Balance', remaining: 120, unit: 'credits' }] }));
  assert.deepEqual(codexCredits.meters, [{ meterId: 'balance', label: 'Balance', remaining: 120, unit: 'credits', status: 'ok' }]);
  assert.deepEqual(only(pool('p', { meters: [{ id: 'mystery' }] })).meters, [{ meterId: 'mystery' }]);
  assert.deepEqual(only(pool('p', { meters: [{ id: 'spend', used: 0, unit: 'USD' }] })).meters[0].used, 0, 'a reported zero is kept');
});

test('Claude and Codex mappings follow the RFD examples', () => {
  const plan = demoPool('claude-plan');
  assert.deepEqual(plan.meters.map((m) => [m.meterId, m.window, m.usedPercent]), [['five_hour', 'PT5H', 74], ['seven_day', 'P7D', 41]]);
  const opus = only(pool('claude-opus-weekly', { label: 'Opus weekly', meters: [meter('seven_day', 'P7D', 30)] }));
  assert.equal(opus.label, 'Opus weekly');
  assert.deepEqual(demoPool('codex').meters.map((m) => [m.meterId, m.window, m.usedPercent]), [['primary', 'PT5H', 12], ['secondary', 'P7D', 20]]);
  const unlimited = only(pool('codex-credits', { kind: 'credits', state: 'available', note: 'Unlimited credits' }));
  assert.deepEqual([unlimited.state, unlimited.meters, unlimited.description], ['available', [], 'Unlimited credits']);
});

test('currency amounts are numbers in main units', () => {
  assert.deepEqual(demoPool('deepseek').meters[0], { meterId: 'balance', label: 'Balance', remaining: 150, unit: 'CNY', status: 'ok' });
  assert.deepEqual(demoPool('claude-api').meters[0], { meterId: 'balance', label: 'Balance', usedPercent: 20, limit: 100, remaining: 80, unit: 'USD', status: 'ok' });
});

test('expiry, reserve and badge travel only in pool._meta.poolguyswag', () => {
  const reserve = only(resetCredits());
  const meta = reserve._meta.poolguyswag;
  assert.deepEqual([meta.badge, meta.reserve, meta.kind, meta.provider], ['EXPIRING', true, 'reserve', 'codex']);
  assert.equal(meta.source, 'live');
  assert.equal(demoPool('claude-api')._meta.poolguyswag.source, 'demo');
  assert.match(meta.expiresAt, RFC3339);
  assert.equal(demoPool('claude-api')._meta.poolguyswag.badge, 'EXPIRING');
  assert.equal('reserve' in demoPool('claude-api')._meta.poolguyswag, false);
  assert.equal('expiresAt' in demoPool('codex')._meta.poolguyswag, false);
  for (const p of [...demo.pools, reserve, ...combined.pools]) {
    for (const key of ['expiresAt', 'reserve', 'badge', 'status']) assert.equal(key in p, false, `${p.poolId}.${key}`);
  }
});

test('meter.status: warning from the tight threshold, exceeded at the limit', () => {
  const statusAt = (percent, options) => only(pool('p', { meters: [meter('seven_day', 'P7D', percent)] }), options).meters[0].status;
  assert.deepEqual([0, 84.9, 85, 99.9, 100, 104].map((p) => statusAt(p)), ['ok', 'ok', 'warning', 'warning', 'exceeded', 'exceeded']);
  assert.equal(statusAt(60, { thresholds: { tight: 60 } }), 'warning');
  assert.equal(only(pool('p', { meters: [meter('w', 'P7D', 104)] })).meters[0].usedPercent, 104, 'over-limit usage is reported as is');
  const balanceStatus = (remaining) => only(credits('c', remaining)).meters[0].status;
  assert.deepEqual([50, 1.5, 0].map(balanceStatus), ['ok', 'warning', 'exceeded']);
  assert.equal('status' in only(pool('p', { meters: [{ id: 'cap', limit: 10 }] })).meters[0], false);
});

test('pool.state: available, exhausted, unavailable, or absent when unknown', () => {
  assert.equal(only(claudePlan(74)).state, 'available', 'TIGHT is still usable');
  assert.equal(only(claudePlan(100)).state, 'exhausted');
  assert.equal(only(credits('c', 0)).state, 'exhausted');
  assert.equal(only(credits('c', 50, -DAY)).state, 'exhausted', 'expired credits');

  const missing = only(pool('claude-plan', { probe: { ok: false, skipped: 'not installed' }, note: 'claude CLI not found on PATH' }));
  assert.deepEqual([missing.state, missing.description, missing.meters], ['unavailable', 'Not installed: claude CLI not found on PATH', []]);

  const failed = only(pool('codex', { probe: { ok: false, error: 'timed out after 15s' } }));
  assert.equal('state' in failed, false, 'absent means: we do not know');
  assert.equal(failed.description, 'Probe failed: timed out after 15s');
  assert.equal('state' in only(pool('p')), false);
});

test('reset prose that could not be resolved is an extension, not resetsAt', () => {
  const [m] = only(pool('p', { meters: [{ id: 'five_hour', window: 'PT5H', usedPercent: 40, resetsRaw: 'soon' }] })).meters;
  assert.equal('resetsAt' in m, false);
  assert.deepEqual(m._meta, { poolguyswag: { resetsRaw: 'soon' } });
});

test('--jsonrpc wraps the snapshot as a quota/status_update notification', () => {
  const snapshot = combined;
  assert.deepEqual(toAcpJsonRpc(snapshot), { jsonrpc: '2.0', method: 'quota/status_update', params: snapshot });
  assert.equal(snapshot.pools[1]._meta.poolguyswag.expiresAt, at(13 * DAY));
});
