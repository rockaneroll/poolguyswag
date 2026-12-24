// A 200 answer whose body is not JSON, for the two probes that use fetch.
// Real Response objects are used, so the runtime's own parser fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probeDeepseek } from '../src/probes/deepseek.mjs';
import { probeOpenRouter } from '../src/probes/openrouter.mjs';
import { fakeKey, sealedDeps } from './helpers.mjs';

const PROBES = [
  { probe: probeOpenRouter, env: 'OPENROUTER_API_KEY', label: 'OpenRouter key request' },
  { probe: probeDeepseek, env: 'DEEPSEEK_API_KEY', label: 'DeepSeek balance request' },
];

const run = async ({ probe, env }, body, key = fakeKey()) => {
  const fetch = async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  const pools = await probe({ deps: sealedDeps({ env: { [env]: key }, fetch }) });
  assert.equal(pools.length, 1);
  return pools[0];
};

test('a body that is not JSON is named as such, and none of it is quoted', async () => {
  const key = fakeKey();
  const bodies = ['<!DOCTYPE html><title>Sign in</title>', '', '{"data": ', `${key} is not a valid key`];
  for (const target of PROBES) {
    for (const body of bodies) {
      const pool = await run(target, body, key);
      assert.deepEqual(pool.probe, { ok: false, error: `${target.label} returned invalid JSON` }, JSON.stringify(body));
      assert.deepEqual(pool.meters, []);
    }
  }
});

test('a timeout or a lost connection while the body is read is not called invalid JSON', async () => {
  const failures = [new TypeError('terminated'), new DOMException('reading timed out', 'TimeoutError'), new DOMException('reading aborted', 'AbortError')];
  for (const target of PROBES) {
    for (const failure of failures) {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"data": '));
          controller.error(failure);
        },
      });
      const pool = await run(target, body);
      assert.equal(pool.probe.ok, false);
      assert.match(pool.probe.error, /terminated|timed out|aborted/, `${target.label}: ${failure.name}`);
    }
  }
});
