import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { deriveStatus } from '../src/model.mjs';
import { manualPool } from '../src/probes/manual.mjs';

const grant = {
  id: 'monthly',
  balance: 80,
  granted: 100,
  renews: 'monthly',
  expiresAt: '2027-01-31T12:30:00Z',
  balanceAsOf: '2027-01-10T00:00:00Z',
};

test('the old balance becomes unknown at the renewal instant', () => {
  const [entry] = resolveConfig({ pools: [grant] }).pools;
  const before = manualPool(entry, '2027-01-31T12:29:59.999Z');
  assert.equal(before.expiresAt, '2027-01-31T12:30:00.000Z');
  assert.equal(before.meters[0].remaining, 80);
  assert.equal(before.meters[0].usedPercent, 20);

  const after = manualPool(entry, entry.expiresAt);
  assert.equal(after.expiresAt, '2027-02-28T12:30:00.000Z');
  assert.equal(after.meters[0].remaining, undefined);
  assert.equal(after.meters[0].usedPercent, undefined);
  assert.equal(after.meters[0].limit, 100);
  assert.equal(deriveStatus(after, { now: entry.expiresAt }), 'UNKNOWN');
});

test('an expiry in a later month does not move to an earlier month', () => {
  const later = { ...grant, expiresAt: '2027-03-31T12:30:00Z' };
  const pool = manualPool(later, '2027-01-20');
  assert.equal(pool.expiresAt, '2027-03-31T12:30:00.000Z');
  assert.equal(pool.meters[0].remaining, undefined);
  const current = { ...later, balanceAsOf: '2027-02-28T12:30:00Z' };
  assert.equal(manualPool(current, '2027-01-20').meters[0].remaining, undefined);
  assert.equal(manualPool(current, '2027-03-01').meters[0].remaining, 80);
});

test('short months clamp the UTC day without moving the original anchor', () => {
  for (const [now, end] of [
    ['2027-02-01', '2027-02-28'],
    ['2027-02-28T12:30:00Z', '2027-03-31'],
    ['2027-09-15', '2027-09-30'],
    ['2027-12-31T23:00:00Z', '2028-01-31'],
    ['2028-02-10', '2028-02-29'],
    ['2028-02-29T12:30:00Z', '2028-03-31'],
  ]) {
    const pool = manualPool(grant, new Date(now));
    assert.equal(pool.expiresAt, end + 'T12:30:00.000Z');
    assert.equal(pool.meters[0].remaining, undefined);
  }
});

test('only a reading in this period supplies a balance, including zero', () => {
  const now = Date.parse('2028-03-01T00:00:00Z');
  const read = (balanceAsOf) => manualPool({ ...grant, balance: 0, balanceAsOf }, now);
  assert.equal(read('2028-02-29T12:29:59Z').meters[0].remaining, undefined);
  assert.equal(read('2028-02-29T12:30:00Z').meters[0].remaining, 0);
  assert.equal(read('2028-03-31T12:30:00Z').meters[0].remaining, undefined);
});

test('monthly timestamps use UTC and respect explicit offsets', () => {
  const now = '2027-02-01T00:00:00Z';
  const pool = manualPool({
    ...grant,
    expiresAt: '2027-02-01T00:30:00+12:00',
    balanceAsOf: '2027-01-31T12:29:59',
  }, now);
  assert.equal(pool.expiresAt, '2027-02-28T12:30:00.000Z');
  assert.equal(pool.meters[0].remaining, undefined);
  const bare = manualPool({ ...grant, expiresAt: '2027-01-31T12:30' }, now);
  assert.equal(bare.expiresAt, pool.expiresAt);
});

test('renewal fields are checked and a grant without a balance is valid', () => {
  const config = (fields) => resolveConfig({ pools: [{ id: 'p', ...fields }] });
  assert.throws(() => config({ renews: 'weekly' }), /renews/);
  assert.throws(() => config({ renews: 'monthly' }), /expiresAt/);
  assert.throws(() => config({ renews: 'monthly', expiresAt: grant.expiresAt, balance: 0 }), /balanceAsOf/);
  assert.throws(() => config({ ...grant, balanceAsOf: 'invalid' }), /balanceAsOf/);
  assert.doesNotThrow(() => config({ renews: 'monthly', expiresAt: grant.expiresAt }));
});

test('renewal dates reject impossible days and ambiguous timestamps', () => {
  const config = (fields) => resolveConfig({ pools: [{ ...grant, ...fields }] });
  for (const field of ['expiresAt', 'balanceAsOf']) {
    for (const date of ['2027-02-30T12:00:00Z', '2027-02-29', '2027-01-31 23:30', '+002027-01-31T23:30']) {
      assert.throws(() => config({ [field]: date }), new RegExp(field));
    }
    assert.doesNotThrow(() => config({ [field]: '2028-02-29' }));
  }
});

test('one-time credits still expire without rolling forward', () => {
  const now = '2028-03-01T00:00:00Z';
  const once = manualPool({ id: 'once', balance: 30, expiresAt: grant.expiresAt }, now);
  assert.equal(once.expiresAt, '2027-01-31T12:30:00.000Z');
  assert.equal(once.meters[0].remaining, 30);
  assert.equal(deriveStatus(once, { now }), 'EXHAUSTED');
});
