import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { main } from '../src/cli.mjs';
import { MAX_MESSAGE_BYTES } from '../src/mcp.mjs';
import { NOW, NOWHERE, fakeKey, forbidden, runCli, sealedDeps, tempDir } from './helpers.mjs';

const request = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const init = request(0, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
const status = request('read', 'quota/status', {});

async function exchange(lines, flags = ['--demo'], env = {}) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let replies = '';
  let errors = '';
  stdout.on('data', chunk => { replies += chunk; });
  stderr.on('data', chunk => { errors += chunk; });
  const code = await main(['acp', ...flags], {
    stdin: Readable.from([lines.join('\n')]), stdout, stderr, env, now: NOW, cwd: NOWHERE, home: NOWHERE,
    deps: sealedDeps(), spawn: forbidden('run a task'),
  });
  assert.equal(code, 0, errors);
  assert.equal(errors, '');
  return replies.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('acp advertises the draft quota capability and answers without a session, including at EOF', async () => {
  const out = await exchange([init, request(undefined, 'quota/status'), status]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, 0);
  assert.equal(out[0].result.protocolVersion, 1);
  assert.deepEqual(out[0].result.agentCapabilities, { quota: {} });
  const snapshot = JSON.parse((await runCli(['budget', '--acp', '--demo'])).stdout);
  assert.deepEqual(out[1], { jsonrpc: '2.0', id: 'read', result: snapshot });
});

test('acp validates initialization and status params, and accepts request metadata', async () => {
  const out = await exchange([
    status, request(1, 'initialize', { protocolVersion: '1' }), init, init,
    request(2, 'quota/status', { sessionId: 'extra' }), request(3, 'quota/status', []),
    request(4, 'session/new'), request(5, 'quota/status', { _meta: {} }),
  ]);
  assert.deepEqual(out.map(m => m.error?.code), [-32600, -32602, undefined, -32600, -32602, -32602, -32601, undefined]);
  assert.equal(out[6].id, 4);
  assert.ok(out[7].result.pools.length);
});

test('acp accepts a newer client version and rejects malformed optional fields without consuming initialization', async () => {
  const out = await exchange([
    request(1, 'initialize', { protocolVersion: 1, clientCapabilities: [] }),
    request(2, 'initialize', { protocolVersion: 2 }),
    request(3, 'quota/status', { _meta: null }), request(4, 'quota/status'),
  ]);
  assert.equal(out[0].error.code, -32602);
  assert.equal(out[1].result.protocolVersion, 1);
  assert.equal(out[2].error.code, -32602);
  assert.ok(out[3].result.pools.length);
});

test('acp recovers from broken JSON and a too-large line without losing the next request', async () => {
  const out = await exchange([init, '{', 'x'.repeat(MAX_MESSAGE_BYTES + 1), status]);
  assert.deepEqual(out.map(m => m.error?.code), [undefined, -32700, -32600, undefined]);
  assert.equal(out[1].id, null);
  assert.equal(out[2].id, null);
  assert.equal(out[3].id, 'read');
  assert.deepEqual(await exchange([]), []);
});

test('acp masks pool data and strips URL credentials and query strings', async (t) => {
  const path = join(tempDir(t), 'config.json');
  const key = fakeKey('sample');
  writeFileSync(path, JSON.stringify({
    history: false,
    probes: { claude: false, codex: false, deepseek: false, copilot: false, openrouter: false, gemini: false, cursor: false },
    pools: [{ id: 'example', label: key, kind: 'credits', unit: 'USD', balance: 2, url: `https://example:${key}@example.org/path?q=unused` }],
  }));
  const out = await exchange([init, status], ['--config', path], { DEEPSEEK_API_KEY: key });
  assert.ok(!JSON.stringify(out).includes(key));
  assert.equal(out[1].result.pools[0].url, 'https://example.org/path');
});
