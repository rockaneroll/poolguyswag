import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probeGemini } from '../src/probes/gemini.mjs';
import { probeCursor } from '../src/probes/cursor.mjs';
import { collectPools } from '../src/probes/index.mjs';
import { resolveConfig } from '../src/config.mjs';
import { fakeFetch, fakeKey, sealedDeps, spawnPrinting } from './helpers.mjs';

// NOTE: helpers.mjs and the probe sources were not visible when this was written.
// Probe/collectPools/fakeFetch signatures follow the stated contracts; the
// sealedDeps/spawnPrinting/fakeKey signatures, pool shape and DEFAULT_COMMANDS
// are still assumptions.
const DEFAULT_COMMANDS = {
  openrouter: 'aider --model openrouter/auto --message {task}',
  copilot: 'gh copilot suggest {task}',
  gemini: 'gemini -p {task}',
  cursor: 'agent -p {task}',
};

// Runs a probe against sealed deps: no live network, only the given binaries "exist".
// Probes take `{ deps }` and resolve to `Pool[]`.
const run = async (probe, { env = {}, bins = {} } = {}) => {
  const deps = sealedDeps({ env, which: (name) => (bins[name] ? `/opt/fake/bin/${name}` : null) });
  return probe({ deps });
};

const skippedReason = (pool) => (pool.probe ?? pool).skipped;

test('probeGemini: no gemini binary and no GEMINI_API_KEY -> skipped', async () => {
  const [pool] = await run(probeGemini);
  assert.equal(skippedReason(pool), 'not installed');
});

test('probeGemini: binary -> subscription, API key only -> payg without leaking the key', async () => {
  const [sub] = await run(probeGemini, { bins: { gemini: '0.9.0\n' } });
  assert.equal(sub.probe.ok, true);
  assert.equal(sub.kind, 'subscription');
  assert.deepEqual(sub.meters, []);

  const key = fakeKey('gemini');
  const pools = await run(probeGemini, { env: { GEMINI_API_KEY: key } });
  assert.equal(pools[0].probe.ok, true);
  assert.equal(pools[0].kind, 'payg');
  assert.deepEqual(pools[0].meters, []);
  assert.equal(JSON.stringify(pools).includes(key), false);
});

test('probeCursor: no cursor/agent binary and no CURSOR_API_KEY -> skipped', async () => {
  const [pool] = await run(probeCursor);
  assert.equal(skippedReason(pool), 'not installed');
});

test('probeCursor: agent binary -> ok with note, API key only -> ok without leaking the key', async () => {
  const [viaAgent] = await run(probeCursor, { bins: { agent: '2025.09.01\n' } });
  assert.equal(viaAgent.probe.ok, true);
  assert.deepEqual(viaAgent.meters, []);
  assert.match(String(viaAgent.note ?? viaAgent.probe.note), /agent/i);

  const key = fakeKey('cursor');
  const pools = await run(probeCursor, { env: { CURSOR_API_KEY: key } });
  assert.equal(pools[0].probe.ok, true);
  assert.deepEqual(pools[0].meters, []);
  assert.equal(JSON.stringify(pools).includes(key), false);
});

test('collectPools: only the four new probes enabled -> ordered pools with default commands', async () => {
  const config = resolveConfig({
    probes: { claude: false, codex: false, deepseek: false },
  });
  const deps = sealedDeps({
    env: {
      OPENROUTER_API_KEY: fakeKey('openrouter'),
      GEMINI_API_KEY: fakeKey('gemini'),
      CURSOR_API_KEY: fakeKey('cursor'),
    },
    fetch: fakeFetch(
      { data: { usage: 1.5, limit: 10, limit_remaining: 8.5 } },
      { status: 200 },
    ),
    which: (name) => (['gemini', 'agent'].includes(name) ? `/opt/fake/bin/${name}` : null),
  });

  const pools = await collectPools({ config, deps });

  assert.deepEqual(
    pools.map((p) => p.id),
    ['openrouter', 'copilot', 'gemini', 'cursor'],
  );
  assert.deepEqual(
    Object.fromEntries(pools.map((p) => [p.id, p.command])),
    DEFAULT_COMMANDS,
  );
});
