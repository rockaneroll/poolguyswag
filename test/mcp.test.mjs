import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { INVALID_PARAMS, INVALID_REQUEST, MCP_PROTOCOL_VERSION, METHOD_NOT_FOUND, PARSE_ERROR, runMcpServer } from '../src/mcp.mjs';
import { resolveConfig } from '../src/config.mjs';
import { NOW, fakeFetch, fakeKey, runCli, sealedDeps } from './helpers.mjs';

const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const call = (id, name, args) => rpc(id, 'tools/call', { name, arguments: args });
const payload = (res) => res.result.structuredContent ?? JSON.parse(res.result.content[0].text);

async function exchange(lines, opts = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on('data', (chunk) => chunks.push(chunk));
  const done = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps(), ...opts });
  stdin.end(lines.join('\n') + '\n');
  await done;
  await new Promise((resolve) => setImmediate(resolve));
  return Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

test('handshake: initialize, initialized notification, ping', async () => {
  const out = await exchange([
    rpc(1, 'initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    rpc(2, 'ping'),
  ]);
  assert.equal(out.length, 2, 'notification must not produce a response');
  assert.equal(out[0].jsonrpc, '2.0');
  assert.equal(out[0].id, 1);
  assert.equal(out[0].result.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.deepEqual(out[0].result.capabilities, { tools: {} });
  assert.equal(out[0].result.serverInfo.name, 'poolguyswag');
  assert.equal(out[1].id, 2);
  assert.deepEqual(out[1].result, {});
});

test('tools/list exposes exactly the three pgs tools', async () => {
  const [uninit, , res] = await exchange([rpc(0, 'tools/list'), rpc(1, 'initialize', {}), rpc(2, 'tools/list')]);
  assert.equal(uninit.error.code, INVALID_REQUEST);
  const names = res.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['pgs_budget', 'pgs_plan', 'pgs_pools']);
  for (const tool of res.result.tools) {
    assert.equal(typeof tool.description, 'string');
    assert.equal(tool.inputSchema.type, 'object');
  }
});

test('tools/call pgs_budget and pgs_pools in demo mode', async () => {
  const [, ...out] = await exchange(
    [rpc(0, 'initialize', {}), call(1, 'pgs_budget', { demo: true }), call(2, 'pgs_pools', { demo: true })],
  );
  assert.notEqual(out[0].result.isError, true);
  const budget = payload(out[0]);
  assert.equal(budget.pools.length, 4);
  for (const pool of budget.pools) {
    assert.equal(typeof pool.id, 'string');
    assert.equal(typeof pool.status, 'string');
    assert.ok(pool.status.length > 0);
  }
  const pools = payload(out[1]);
  assert.ok(Array.isArray(pools.pools) && pools.pools.length > 0);
  for (const pool of pools.pools) {
    assert.equal(typeof pool.id, 'string');
    assert.equal(typeof pool.provider, 'string');
    assert.equal(typeof pool.kind, 'string');
    assert.equal(typeof pool.configured, 'boolean');
    assert.ok('state' in pool);
  }
});

test('tools/call pgs_plan recommends a pool, and isError when nothing is available', async () => {
  const args = { task: 'refactor auth', type: 'code', complexity: 'complex', demo: true };
  const [, ok] = await exchange([rpc(0, 'initialize', {}), call(1, 'pgs_plan', args)]);
  assert.notEqual(ok.result.isError, true);
  const plan = payload(ok);
  assert.ok(plan.recommended);
  assert.equal(typeof plan.reason, 'string');
  assert.ok(Array.isArray(plan.fallbackOrder));
  assert.equal(typeof plan.commandName, 'string');
  assert.equal(plan.command, undefined);

  const [, empty] = await exchange(
    [rpc(0, 'initialize', {}), call(2, 'pgs_plan', { task: 'refactor auth', type: 'code' })],
    {
      config: resolveConfig({
        probes: { claude: false, codex: false, deepseek: false, openrouter: false, copilot: false, gemini: false, cursor: false },
        pools: [],
      }),
      deps: sealedDeps(),
    },
  );
  assert.equal(empty.id, 2);
  assert.equal(empty.result.isError, true);
});

test('protocol and parameter errors map to JSON-RPC codes', async () => {
  assert.deepEqual([PARSE_ERROR, INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS], [-32700, -32600, -32601, -32602]);
  const [, ...out] = await exchange(
    [
      rpc(0, 'initialize', {}),
      '{not json',
      JSON.stringify({ jsonrpc: '1.0', id: 2, method: 'ping' }),
      rpc(3, 'does/not/exist'),
      call(4, 'pgs_nope', {}),
      call(5, 'pgs_plan', { demo: true }),
      call(6, 'pgs_plan', { task: 'x', type: 'banana', demo: true }),
      call(7, 'pgs_budget', { demo: true, bogus: 1 }),
    ],
  );
  assert.equal(out.length, 7);
  assert.equal(out[0].error.code, PARSE_ERROR);
  assert.equal(out[0].id, null);
  assert.equal(out[1].error.code, INVALID_REQUEST);
  assert.equal(out[2].error.code, METHOD_NOT_FOUND);
  assert.equal(out[2].id, 3);
  for (const res of out.slice(3)) {
    assert.equal(res.error.code, INVALID_PARAMS, `id ${res.id}`);
    assert.equal(typeof res.error.message, 'string');
    assert.equal(res.result, undefined);
  }
});

test('oversized message is rejected and the stream keeps working', async () => {
  const big = rpc(1, 'ping', { pad: 'x'.repeat(300) });
  assert.ok(Buffer.byteLength(big) > 128);
  const out = await exchange([big, rpc(2, 'ping')], { maxMessageBytes: 128 });
  assert.equal(out.length, 2);
  assert.equal(out[0].error.code, INVALID_REQUEST);
  assert.equal(out[0].error.code, -32600);
  assert.match(out[0].error.message, /128|max/i);
  assert.equal(out[1].id, 2);
  assert.deepEqual(out[1].result, {});
});

test('secrets are redacted from tool output; pgs mcp --help lists tools', async () => {
  const secret = fakeKey();
  const [, ...out] = await exchange([rpc(0, 'initialize', {}), call(1, 'pgs_budget', {})], {
    deps: sealedDeps({
      env: { OPENROUTER_API_KEY: secret },
      fetch: fakeFetch(null, { reject: new Error(`upstream rejected key ${secret}`) }),
    }),
    env: { OPENROUTER_API_KEY: secret },
    config: resolveConfig({
      probes: { claude: false, codex: false, deepseek: false, copilot: false, gemini: false, cursor: false, openrouter: true },
    }),
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 1);
  const raw = JSON.stringify(out);
  assert.ok(!raw.includes(secret), 'raw secret must never appear in MCP output');
  assert.match(raw, /\*{2,}|redact|masked|…/i);

  const help = await runCli(['mcp', '--help']);
  assert.equal(help.code, 0);
  for (const name of ['pgs_budget', 'pgs_plan', 'pgs_pools']) {
    assert.match(help.stdout, new RegExp(name));
  }
});
