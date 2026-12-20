import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { runMcpServer } from '../src/mcp.mjs';
import { redact } from '../src/redact.mjs';
import { NOW, sealedDeps, tempDir } from './helpers.mjs';

const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const INIT = { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } };

test('a synchronous write callback with write() returning false still waits for drain', async () => {
  const stdout = new EventEmitter();
  let writes = 0;
  stdout.write = (chunk, cb) => { writes += 1; if (typeof cb === 'function') cb(); return false; };
  let resolved = false;
  let drainedBeforeResolve = false;
  setTimeout(() => { drainedBeforeResolve = !resolved; stdout.emit('drain'); }, 40);
  const stdin = new PassThrough();
  const p = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps() }).then(() => { resolved = true; });
  stdin.end(rpc(1, 'ping') + '\n');
  await p;
  assert.equal(drainedBeforeResolve, true);
  assert.ok(writes >= 1);
});

test('an env secret that contains a status word is masked and statuses stay intact', async (t) => {
  const secret = ['river', 'CALM', '927164'].join('-');
  const opts = { secrets: [secret], home: '' };
  const masked = redact(`pw ${secret} here`, opts);
  assert.ok(!masked.includes('927164'));
  assert.ok(masked.includes('<redacted>'));
  assert.equal(redact('status CALM ok', opts), 'status CALM ok');
  const probes = { claude: false, codex: false, deepseek: false, openrouter: false, copilot: false, gemini: false, cursor: false };
  const config = await resolveConfig({ probes, pools: [{ id: 'n', kind: 'credits', balance: 10, unit: 'USD', note: `pw ${secret}` }] });
  const budget = async (env) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.setEncoding('utf8');
    let out = '';
    stdout.on('data', (chunk) => { out += chunk; });
    const done = runMcpServer({ stdin, stdout, config, env, home: tempDir(t), now: () => NOW, deps: sealedDeps() });
    stdin.end(`${rpc(1, 'initialize', INIT)}\n${rpc(2, 'tools/call', { name: 'pgs_budget', arguments: {} })}\n`);
    await done;
    return out.trim().split('\n').map((line) => JSON.parse(line)).find((msg) => msg.id === 2).result.content[0].text;
  };
  const text = await budget({ MY_PASSWORD: secret });
  assert.ok(!text.includes('927164'));
  assert.equal(typeof JSON.parse(text), 'object');
  // Only checked when the same budget without the secret reports a CALM status.
  if ((await budget({})).includes('"CALM"')) assert.ok(text.includes('"CALM"'));
});

test('a stdout error while the server is idle rejects promptly', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdout.resume();
  const boom = new Error('stdout broke');
  const server = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps() });
  stdin.write(rpc(1, 'ping') + '\n');
  setTimeout(() => stdout.emit('error', boom), 30);
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('server did not reject in time')), 1000); });
  try {
    await assert.rejects(Promise.race([server, timeout]), (err) => err === boom);
    assert.equal(stdout.listenerCount('error'), 0);
  } finally {
    clearTimeout(timer);
    stdin.destroy();
  }
});

test('overlapping secrets are fully redacted; idle stdout close resolves the server', async () => {
  const out = redact('note river-CALM927164 and river-CALM end', { secrets: ['river-CALM', 'river-CALM927164'], home: '' });
  assert.ok(!out.includes('river-CALM'));
  assert.ok(!out.includes('927164'));

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdout.resume();
  const server = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps() });
  stdin.write(rpc(1, 'ping') + '\n');
  setTimeout(() => stdout.destroy(), 30);
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('server did not resolve in time')), 1000); });
  try {
    await Promise.race([server, timeout]);
    assert.equal(stdout.listenerCount('error'), 0);
  } finally {
    clearTimeout(timer);
    stdin.destroy();
  }
});

test('stdout closing while busy ends the server cleanly', async () => {
  const stdin = new PassThrough();
  const stdout = new EventEmitter();
  stdout.write = (chunk, cb) => { setImmediate(() => { cb(); setImmediate(() => stdout.emit('close')); }); return true; };
  const server = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps() });
  stdin.write(rpc(1, 'ping') + '\n');
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('server did not resolve in time')), 1000); });
  try {
    await Promise.race([server, timeout]);
    assert.equal(stdin.listenerCount('data'), 0);
  } finally {
    clearTimeout(timer);
    stdin.destroy();
  }
});

test('idle stdout error removes stdin listeners', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdout.resume();
  const server = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps() });
  stdin.write(rpc(1, 'ping') + '\n');
  const err = new Error('boom');
  setTimeout(() => stdout.emit('error', err), 30);
  try {
    await assert.rejects(server, (e) => e === err);
    assert.equal(stdin.listenerCount('data'), 0);
  } finally {
    stdin.destroy();
  }
});
