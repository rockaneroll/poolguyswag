import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { createMcpHandler, MCP_PROTOCOL_VERSION } from '../src/mcp.mjs';
import { NOW_MS, fakeFetch, fakeKey, sealedDeps } from './helpers.mjs';

const balance = { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '25' }] };

async function server(fetch) {
  let time = NOW_MS;
  const now = () => new Date(time);
  const env = { DEEPSEEK_API_KEY: fakeKey() };
  const config = resolveConfig({
    probes: { claude: false, codex: false, deepseek: true, copilot: false, gemini: false, cursor: false, openrouter: true },
  });
  const handle = createMcpHandler({ env, config, now, deps: sealedDeps({ env, now, fetch }) });
  let id = 0;
  const send = (method, params) => handle({ jsonrpc: '2.0', id: ++id, method, params });
  await send('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  return {
    advance(ms) { time += ms; },
    async call(name, args = {}) {
      const reply = await send('tools/call', { name, arguments: args });
      assert.equal(reply.error, undefined);
      assert.notEqual(reply.result.isError, true);
      return JSON.parse(reply.result.content[0].text);
    },
  };
}

test('the three MCP tools reuse a reading until 30 seconds, even with an unconfigured provider', async () => {
  const fetch = fakeFetch(balance);
  const { call, advance } = await server(fetch);
  await call('pgs_pools');
  advance(10_000);
  await call('pgs_plan', { task: 'write tests', type: 'code', allow_payg: true });
  advance(19_999);
  const snapshot = await call('pgs_budget');
  assert.equal(fetch.calls.length, 1);
  assert.equal(snapshot.checkedAt, new Date(NOW_MS).toISOString());
  advance(1);
  const fresh = await call('pgs_budget');
  assert.equal(fetch.calls.length, 2);
  assert.equal(fresh.checkedAt, new Date(NOW_MS + 30_000).toISOString());
});

test('concurrent calls wait for the same probe, even if the clock advances', async () => {
  const fetch = fakeFetch(balance);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { call, advance } = await server(async (...args) => {
    started.resolve();
    await release.promise;
    return fetch(...args);
  });
  const first = call('pgs_budget');
  await started.promise;
  advance(31_000);
  const second = call('pgs_budget');
  release.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(fetch.calls.length, 1);
  assert.equal(a.checkedAt, b.checkedAt);
});

test('a failed probe is tried again and only the successful reading is kept', async () => {
  const fail = fakeFetch(null, { status: 503 });
  const ok = fakeFetch(balance);
  const { call } = await server((...args) => (fail.calls.length ? ok : fail)(...args));
  const failed = await call('pgs_pools');
  assert.equal(failed.pools.find(p => p.id === 'deepseek').state, 'error');
  const fresh = await call('pgs_pools');
  assert.equal(fresh.pools.find(p => p.id === 'deepseek').state, 'available');
  await call('pgs_budget');
  assert.equal(fail.calls.length, 1);
  assert.equal(ok.calls.length, 1);
});

test('demo data and separate servers never share a real reading', async () => {
  const fetch = fakeFetch(balance);
  const first = await server(fetch);
  const other = await server(fetch);
  const real = await first.call('pgs_budget');
  const demo = await first.call('pgs_budget', { demo: true });
  assert.ok(demo.pools.every(p => p.source === 'demo'));
  assert.ok(real.pools.some(p => p.source === 'live'));
  assert.deepEqual(await first.call('pgs_budget'), real);
  assert.equal(fetch.calls.length, 1);
  await other.call('pgs_pools');
  assert.equal(fetch.calls.length, 2);
});
