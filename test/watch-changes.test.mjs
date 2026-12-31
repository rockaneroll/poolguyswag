import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { compareWatch } from '../src/watch-changes.mjs';
import { runWatch } from '../src/watch-loop.mjs';
import { at, NOW_MS, runCli } from './helpers.mjs';

const pool = (usedPercent, overrides = {}) => ({
  id: 'plan', label: 'Plan', probe: { ok: true },
  meters: [{ id: 'short', window: 'PT5H', usedPercent }], ...overrides,
});
const times = { previousAt: NOW_MS, now: NOW_MS + 60_000 };
const diff = (a, b) => compareWatch([a], [b], times).changes;

test('a reset needs two readings of the same window, matched by id', () => {
  const before = pool(21);
  const after = pool(0);
  after.meters.unshift({ id: 'other', window: 'P7D', usedPercent: 0 });
  assert.deepEqual(diff(before, after), [{ label: 'Plan', text: '5h window reset (now 0% used)' }]);
  assert.deepEqual(diff(before, pool(19)), [], 'a correction alone is not a reset');
  assert.deepEqual(diff(before, pool(0, { meters: [after.meters[0]] })), []);
  assert.deepEqual(diff(pool(0), pool(0)), []);
});

test('a window can roll over and already have usage at the next fetch', () => {
  const before = pool(21);
  const after = pool(3);
  before.meters[0].resetsAt = at(30_000);
  after.meters[0].resetsAt = at(5 * 3600_000);
  assert.match(diff(before, after)[0].text, /5h window reset \(now 3% used\)/);
  before.meters[0].resetsAt = at(120_000);
  assert.deepEqual(diff(before, after), [], 'moving a future deadline is not a reset');
});

test('a deadline overdue at the previous fetch can still roll forward', () => {
  const before = pool(21);
  const after = pool(3);
  before.meters[0].resetsAt = at(-30_000);
  after.meters[0].resetsAt = at(5 * 3600_000);
  assert.deepEqual(diff(before, after), [{ label: 'Plan', text: '5h window reset (now 3% used)' }]);
  after.meters[0].resetsAt = before.meters[0].resetsAt;
  assert.deepEqual(diff(before, after), []);
  delete before.meters[0].resetsAt;
  after.meters[0].resetsAt = at(5 * 3600_000);
  assert.deepEqual(diff(before, after), []);
});

test('reported readings use each meter time, falling back to the pool time', () => {
  const live = pool(75, { checkedAt: at(0) });
  const reported = pool(0, { source: 'reported', checkedAt: at(-120_000) });
  assert.deepEqual(diff(live, reported), []);
  reported.meters[0].readAt = at(1_000);
  assert.equal(diff(live, reported).length, 2);
  live.meters[0].readAt = at(2_000);
  assert.deepEqual(diff(live, reported), []);
  reported.checkedAt = at(3_000);
  assert.deepEqual(diff(live, reported), [], 'the meter time wins over the pool time');
});

test('an older cached reading cannot replace the live baseline or ring on recovery', async (t) => {
  const { writes, tick, bells } = await watch(t, [
    pool(71, { checkedAt: at(0) }),
    pool(0, { source: 'reported', checkedAt: at(-120_000) }),
    pool(72, { checkedAt: at(10_000) }),
    pool(60, { source: 'reported', checkedAt: at(12_000) }),
  ], { bell: true });
  await tick(5_000);
  assert.match(writes.at(-1), /0% used/, 'the panel can still display the fallback');
  assert.equal(bells(), 0);
  await tick(5_000);
  assert.equal(bells(), 0);
  assert.doesNotMatch(writes.at(-1), /window reset|→/);
  await tick(5_000);
  assert.match(writes.at(-1), /TIGHT → WARM/);
  assert.equal(bells(), 1);
});

test('badges move up and down using the configured thresholds', () => {
  assert.deepEqual(diff(pool(59), pool(71)), [{ label: 'Plan', text: 'WARM → TIGHT' }]);
  assert.deepEqual(diff(pool(71), pool(59)), [{ label: 'Plan', text: 'TIGHT → WARM' }]);
  const options = { ...times, thresholds: { warm: 30 } };
  assert.equal(compareWatch([pool(29)], [pool(30)], options).changes[0].text, 'CALM → WARM');
  assert.deepEqual(diff(pool(50), pool(58)), []);
});

test('failed, missing, new and unknown readings never announce a change', () => {
  const good = pool(86);
  for (const other of [
    pool(0, { probe: { ok: false } }), pool(0, { state: 'unavailable' }),
    pool(undefined), pool(0, { id: 'new' }),
  ]) {
    assert.deepEqual(diff(good, other), []);
    assert.deepEqual(diff(other, good), []);
  }
  assert.deepEqual(compareWatch([good], [], times).changes, []);
  assert.deepEqual(compareWatch([], [good], times).changes, []);
});

test('a missing figure on one of several meters cannot change the badge', () => {
  const before = pool(15);
  before.meters.push({ id: 'weekly', window: 'P7D', usedPercent: 95 });
  assert.deepEqual(diff(before, pool(15)), []);
  const after = structuredClone(before);
  delete after.meters[1].usedPercent;
  assert.deepEqual(diff(before, after), []);
  assert.deepEqual(diff(after, before), []);
});

async function watch(t, readings, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: NOW_MS });
  const signals = new EventEmitter();
  const writes = [];
  const stdout = { isTTY: true, write: (text) => writes.push(text) };
  const load = async () => {
    const value = readings.shift();
    if (value instanceof Error) throw value;
    return { pools: Array.isArray(value) ? value : [value] };
  };
  const exit = runWatch({ stdout, signals, load, decide: () => null, intervalS: 5, ...options });
  t.after(() => { signals.emit('SIGINT'); return exit; });
  await setImmediate();
  return {
    writes,
    async tick(ms) { t.mock.timers.tick(ms); await setImmediate(); },
    bells: () => writes.join('').split('\u0007').length - 1,
  };
}

test('watch keeps the last three changes with masked, escaped labels and rings only on fetch', async (t) => {
  const label = 'Private\n\u0007';
  const mask = (v) => JSON.parse(JSON.stringify(v).replaceAll('Private', 'Team'));
  const { writes, tick, bells } = await watch(t, [75, 0, 57, 73].map((p) => pool(p, { label })), { mask, bell: true });
  assert.equal(bells(), 0);
  await tick(5_000);
  assert.equal(bells(), 2, 'one reset and one badge change');
  assert.match(writes.at(-1), /5h window reset/);
  await tick(1_000);
  assert.equal(bells(), 2);
  await tick(4_000);
  await tick(5_000);
  assert.equal(bells(), 4);
  const frame = writes.at(-1);
  assert.doesNotMatch(frame, /window reset|Private/);
  assert.equal(frame.match(/\d\d:\d\d:\d\d  Team\\n\\x07: /g)?.length, 3);
  for (const text of ['TIGHT → CALM', 'CALM → WARM', 'WARM → TIGHT']) assert.ok(frame.includes(text));
});

test('a failed fetch stays silent and preserves the previous reading', async (t) => {
  const { writes, tick, bells } = await watch(t, [pool(75), new Error('offline'), pool(0)], { bell: true });
  await tick(5_000);
  assert.match(writes.at(-1), /refresh failed/);
  assert.doesNotMatch(writes.at(-1), /window reset|TIGHT →/);
  assert.equal(bells(), 0);
  await tick(5_000);
  assert.match(writes.at(-1), /5h window reset/);
  assert.match(writes.at(-1), /TIGHT → CALM/);
  assert.equal(bells(), 2);
});

test('a failed probe preserves only its own last good reading until recovery', () => {
  const plan = pool(75);
  const other = pool(40, { id: 'other', label: 'Other' });
  const next = pool(71, { id: 'other', label: 'Other' });
  const failed = pool(undefined, { probe: { ok: false }, meters: [] });
  const partial = compareWatch([plan, other], [next, failed], times);
  assert.deepEqual(partial.changes, [{ label: 'Other', text: 'CALM → TIGHT' }]);
  const recovered = compareWatch(partial.baseline, [pool(0), next], times);
  assert.deepEqual(recovered.changes, [
    { label: 'Plan', text: '5h window reset (now 0% used)' },
    { label: 'Plan', text: 'TIGHT → CALM' },
  ]);
});

test('watch stays silent by default', async (t) => {
  const { writes, tick, bells } = await watch(t, [pool(0), pool(60)]);
  await tick(5_000);
  assert.match(writes.at(-1), /CALM → WARM/);
  assert.equal(bells(), 0);
});

test('piped watch stays a single identical plain frame with or without --bell', async () => {
  const plain = await runCli(['watch', '--demo']);
  const bell = await runCli(['watch', '--demo', '--bell']);
  assert.equal(bell.code, 0);
  assert.deepEqual(bell, plain);
  assert.match(bell.stdout, /pgs watch/);
  assert.doesNotMatch(bell.stdout, /\u0007|\u001b/);
  assert.match((await runCli(['watch', '--help'])).stdout, /--bell/);
});

test('with --pool, resets, badges and the bell cover only the selected pool', async (t) => {
  const other = (p) => pool(p, { id: 'other', label: 'Other' });
  const { writes, tick, bells } = await watch(t, [
    [pool(75), other(75)],
    [pool(75), other(0)],
    [pool(0), other(0)],
  ], { bell: true, poolId: 'plan' });
  await tick(5_000);
  assert.equal(bells(), 0, 'other pool reset stays silent');
  assert.doesNotMatch(writes.at(-1), /Other|window reset|→/);
  await tick(5_000);
  assert.equal(bells(), 2, 'selected pool reset and badge change ring');
  assert.match(writes.at(-1), /Plan: 5h window reset/);
  assert.match(writes.at(-1), /Plan: TIGHT → CALM/);
});
