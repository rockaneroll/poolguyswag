import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { main } from '../src/cli.mjs';
import { NOW, forbidden, sealedDeps, tempDir } from './helpers.mjs';

const OFF = { claude: false, codex: false, deepseek: false, openrouter: false, copilot: false, gemini: false, cursor: false };
const configWith = (id) => JSON.stringify({ probes: OFF, pools: [{ id, kind: 'credits', balance: 10, unit: 'USD' }] });

/** A real stream (the server waits for each write to finish) that keeps its text. */
function sink() {
  const stream = new PassThrough();
  stream.text = '';
  stream.on('data', (chunk) => { stream.text += chunk; });
  return stream;
}

/** Start `pgs mcp`, ask for the pools once, and return the exit code and pool ids. */
async function poolsFrom(argv, io) {
  const [stdin, stdout, stderr] = [new PassThrough(), sink(), sink()];
  stdin.end([
    { id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { id: 2, method: 'tools/call', params: { name: 'pgs_pools', arguments: {} } },
  ].map((message) => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`).join(''));
  const code = await main(['mcp', ...argv], { env: {}, now: NOW, spawn: forbidden('execute a command'), deps: sealedDeps(), ...io, stdin, stdout, stderr });
  await new Promise((resolve) => setImmediate(resolve));
  const reply = stdout.text.split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((message) => message.id === 2);
  return { code, stdout: stdout.text, stderr: stderr.text, ids: reply && JSON.parse(reply.result.content[0].text).pools.map((pool) => pool.id) };
}

test('mcp --config uses the given file, not the project or user config', async (t) => {
  const cwd = tempDir(t);
  const home = tempDir(t);
  mkdirSync(join(cwd, 'conf'));
  writeFileSync(join(cwd, 'conf', 'mine.json'), configWith('from-flag'));
  writeFileSync(join(cwd, 'poolguyswag.config.json'), configWith('from-project'));
  mkdirSync(join(home, '.config', 'poolguyswag'), { recursive: true });
  writeFileSync(join(home, '.config', 'poolguyswag', 'config.json'), configWith('from-user'));

  assert.deepEqual((await poolsFrom(['--config', join(cwd, 'conf', 'mine.json')], { cwd, home })).ids, ['from-flag']);
  assert.deepEqual((await poolsFrom(['--config', 'conf/mine.json'], { cwd, home })).ids, ['from-flag'], 'relative to the working directory');
  assert.deepEqual((await poolsFrom([], { cwd, home })).ids, ['from-project'], 'without the flag, the project config');
  assert.deepEqual((await poolsFrom([], { cwd: tempDir(t), home })).ids, ['from-user'], 'then the user config');
});

test('mcp stops with an error when the --config file is missing or invalid', async (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, 'broken.json'), '{ not json');
  writeFileSync(join(cwd, 'wrong.json'), JSON.stringify({ pools: 'none' }));

  for (const [file, reason] of [['missing.json', /config file not found/], ['broken.json', /JSON/], ['wrong.json', /invalid config/]]) {
    const { code, stdout, stderr } = await poolsFrom(['--config', file], { cwd, home: cwd });
    assert.equal(code, 1, file);
    assert.equal(stdout, '', `${file}: nothing but protocol messages may reach stdout`);
    assert.match(stderr, reason);
  }
});

test('mcp --demo ignores config files unless --config is given', async (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, 'poolguyswag.config.json'), '{ not json');

  const { code, ids } = await poolsFrom(['--demo'], { cwd, home: cwd });
  assert.equal(code, 0);
  assert.ok(ids.includes('claude-plan'));
  assert.equal((await poolsFrom(['--demo', '--config', 'missing.json'], { cwd, home: cwd })).code, 1);
});
