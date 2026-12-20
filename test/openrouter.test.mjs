import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPENROUTER_KEY_URL, mapOpenRouterKey, probeOpenRouter } from '../src/probes/openrouter.mjs';
import { NOW, fakeFetch, fakeKey, sealedDeps } from './helpers.mjs';

// Contracts:
// - fakeFetch(body, { status, reject }) returns an async fetch fn with a
//   `.calls` array of [url, options]. A raw string body is served as-is
//   (used for malformed JSON).
// - probeOpenRouter({ deps }) resolves to Pool[] (i.e. [pool]), where the pool
//   carries `probe.ok` / `probe.skipped` and `meters[0].id === 'balance'`.
// - mapOpenRouterKey(json, now) returns Pool[] (i.e. [pool]).
// - sealedDeps({ env, fetch }) builds the deps object.

test('missing OPENROUTER_API_KEY is skipped without calling fetch', async () => {
  const fetch = fakeFetch({});
  const pools = await probeOpenRouter({ deps: sealedDeps({ env: {}, fetch }) });

  assert.equal(pools.length, 1);
  const [pool] = pools;
  assert.ok(pool.probe.skipped, 'expected probe to be skipped');
  assert.equal(fetch.calls.length, 0);
});

test('valid key maps to a payg pool with a USD balance meter', async () => {
  const key = fakeKey('openrouter');
  const fetch = fakeFetch({ data: { usage: 12.5, limit: 50, limit_remaining: 37.5 } });
  const pools = await probeOpenRouter({
    deps: sealedDeps({ env: { OPENROUTER_API_KEY: key }, fetch }),
  });

  assert.equal(pools.length, 1);
  const [pool] = pools;
  assert.equal(pool.probe.ok, true);
  assert.equal(pool.id, 'openrouter');
  assert.equal(pool.kind, 'payg');
  assert.equal(pool.state, 'available');

  const meter = pool.meters[0];
  assert.ok(meter, 'expected a balance meter');
  assert.equal(meter.id, 'balance');
  assert.equal(meter.unit, 'USD');
  assert.equal(meter.used, 12.5);
  assert.equal(meter.limit, 50);
  assert.equal(meter.remaining, 37.5);
  assert.equal(meter.usedPercent, 25);

  assert.equal(fetch.calls.length, 1);
  const { url, init } = fetch.calls[0];
  assert.equal(String(url), OPENROUTER_KEY_URL);
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${key}`);
});

test('unlimited and free-tier keys stay available with explanatory notes', () => {
  const [unlimited] = mapOpenRouterKey(
    { data: { usage: 4.5, limit: null, limit_remaining: null } },
    NOW,
  );
  assert.equal(unlimited.state, 'available');
  assert.equal(unlimited.note, 'no key limit set');

  const [freeTier] = mapOpenRouterKey(
    { data: { usage: 0, limit: 1, limit_remaining: 1, is_free_tier: true } },
    NOW,
  );
  assert.equal(freeTier.note, 'free tier');
});

test('key with nothing remaining is exhausted', () => {
  const [pool] = mapOpenRouterKey({ data: { usage: 10, limit: 10, limit_remaining: 0 } }, NOW);
  assert.equal(pool.state, 'exhausted');
});

test('malformed JSON, HTTP 401 and rejected fetch fail without leaking the key', async () => {
  const key = fakeKey('openrouter');
  const failures = {
    'malformed JSON': () => fakeFetch('{"data": '),
    'HTTP 401': () =>
      fakeFetch({ error: { message: 'No auth credentials found' } }, { status: 401 }),
    'rejected fetch': () =>
      fakeFetch({}, { reject: new Error(`connect failed for Authorization: Bearer ${key}`) }),
  };

  for (const [label, makeFetch] of Object.entries(failures)) {
    const fetch = makeFetch();
    const pools = await probeOpenRouter({
      deps: sealedDeps({ env: { OPENROUTER_API_KEY: key }, fetch }),
    });

    assert.equal(pools.length, 1, `${label}: expected a single pool`);
    const [pool] = pools;
    assert.equal(pool.probe.ok, false, `${label}: probe.ok should be false`);
    assert.ok(!JSON.stringify(pools).includes(key), `${label}: key leaked into pools`);
  }
});

import * as poolModel from '../src/model.mjs';

test('a tiny positive balance stays positive and is not exhausted', () => {
  const deriveStatus =
    poolModel.deriveStatus ?? poolModel.default?.deriveStatus ?? poolModel.default;
  assert.equal(typeof deriveStatus, 'function');

  const bodies = [
    { data: { limit: 100, usage: 99.999 } },
    { data: { limit: 100, limit_remaining: 0.001 } },
  ];
  for (const body of bodies) {
    const label = JSON.stringify(body);
    const [pool] = mapOpenRouterKey(body, NOW);
    assert.ok(pool, `expected a pool for ${label}`);
    assert.ok(pool.meters[0].remaining > 0, `remaining should stay positive for ${label}`);
    assert.equal(pool.state, 'available', `state for ${label}`);
    assert.notEqual(deriveStatus(pool, { now: NOW }), 'EXHAUSTED', `status for ${label}`);
  }

  const [spent] = mapOpenRouterKey({ data: { limit: 100, usage: 100 } }, NOW);
  assert.equal(spent.meters[0].remaining, 0);
  assert.equal(spent.state, 'exhausted');
});
