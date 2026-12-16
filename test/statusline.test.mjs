// pgs statusline: the one-line renderer's cache, refresh lock, stdin payload and CLI wiring.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  LOCK_MS, PLACEHOLDER, cacheFile, claimRefresh, holdsRefresh, readCache, readStdinJson, releaseRefresh, renderStatusline,
  runStatusline, writeCache,
} from '../src/statusline.mjs';
import { DAY, NOW_MS, at, fakeKey, forbidden, pool, runCli, tempDir } from './helpers.mjs';

const SGR = /\u001b\[[0-9;]*m/g;
const LINE = 'pgs → Codex · Codex 5h 12% used / 88% left';
const COLORED = 'pgs → \u001b[96;1mCodex\u001b[0m · Codex 5h \u001b[32m12% used\u001b[0m / 88% left';
const DEMO_LINE = 'pgs → Claude API credits · Claude Max plan 5h 74% used / 26% left · 1h12m · $80.00 expires 13d';
const SKIP_WIN32 = { skip: process.platform === 'win32' };

/** Records every call in `fn.calls`, then runs `impl`. */
function spy(impl = () => undefined) {
  const fn = (...args) => {
    fn.calls.push(args);
    return impl(...args);
  };
  fn.calls = [];
  return fn;
}

const stream = () => Object.assign(new EventEmitter(), { isTTY: false, pause() {}, resume() {} });

/** Piped stdin: emits 'data' (if text) then 'end' on the tick after a reader subscribes, so nothing is lost. */
function fakeStdin(text = '') {
  const stdin = stream();
  stdin.once('newListener', () => process.nextTick(() => {
    if (text) stdin.emit('data', Buffer.from(text));
    stdin.emit('end');
  }));
  return stdin;
}

/** The hook payload Claude Code pipes in, for a workspace at `dir`. */
const hookStdin = (dir) => fakeStdin(JSON.stringify({ workspace: { current_dir: dir } }));

/** backgroundSpawn stand-in: every child emits 'spawn' on the next tick; children are kept in `fn.children`. */
function spawner() {
  const fn = spy(() => {
    const child = Object.assign(new EventEmitter(), { unref: spy() });
    fn.children.push(child);
    process.nextTick(() => child.emit('spawn'));
    return child;
  });
  fn.children = [];
  return fn;
}

/** A cache file in a throw-away dir. The clock is fixed at real time because the lock's age is judged by its mtime. */
function setup(t) {
  const dir = tempDir(t);
  const nowMs = Date.now();
  const file = cacheFile({ env: { XDG_CACHE_HOME: dir }, key: 'k' });
  const out = [];
  const run = (mode, options = {}) => runStatusline({
    mode, file, now: () => new Date(nowMs), compute: forbidden('compute a line'),
    write: (text) => out.push(text), spawnRefresh: forbidden('spawn a refresh'), ...options,
  });
  return { file, lock: `${file}.lock`, nowMs, out, run };
}

test('statusline --demo prints one short line, colored unless told otherwise', async () => {
  const demo = (args = [], env = {}) => runCli(['statusline', '--demo', ...args], { env, stdin: fakeStdin() });
  const colored = await demo();
  const quiet = await demo([], { NO_COLOR: '1' });
  const flagged = await demo(['--no-color']);
  for (const { code, stdout } of [colored, quiet, flagged]) {
    assert.equal(code, 0);
    assert.equal(stdout.indexOf('\n'), stdout.length - 1, 'exactly one line, ending in a newline');
    const text = stdout.slice(0, -1).replace(SGR, '');
    assert.ok([...text].length <= 100, `visible length ${[...text].length}`);
    assert.equal(text, DEMO_LINE);
  }
  assert.ok(colored.stdout.includes('\u001b[96'), 'colored even though stdout is a pipe');
  assert.equal(quiet.stdout.includes('\u001b'), false, 'NO_COLOR');
  assert.equal(flagged.stdout.includes('\u001b'), false, '--no-color');

  const key = fakeKey('deepseek');
  const withKey = await demo([], { DEEPSEEK_API_KEY: key });
  assert.equal(withKey.code, 0);
  assert.equal((withKey.stdout + withKey.stderr).includes(key), false);
});

test('renderStatusline never prints what the mask hides', () => {
  const key = fakeKey();
  const hide = (value) => (typeof value === 'string'
    ? value.replaceAll(key, 'hidden')
    : JSON.parse(JSON.stringify(value).replaceAll(key, 'hidden')));
  const pools = [pool('team', {
    label: `Team ${key}`, kind: 'credits', expiresAt: at(13 * DAY),
    meters: [{ id: 'balance', remaining: 80, usedPercent: 20, unit: key }],
  })];
  for (const decision of [{ chosen: { poolId: 'team', label: 'team' } }, { chosen: null }, undefined]) {
    for (const color of [false, true]) {
      const line = renderStatusline({ pools, decision, now: NOW_MS, mask: hide, color });
      assert.equal(line.includes(key), false, 'the secret never reaches the line');
      assert.ok(line.includes('hidden'), 'the masked label is shown instead');
    }
  }
});

test('serve prints a fresh cache without computing or spawning', async (t) => {
  const { file, lock, nowMs, out, run } = setup(t);
  writeCache(file, { at: nowMs - 1000, line: LINE, colored: COLORED });
  const spawnRefresh = spy(forbidden('spawn a refresh'));
  assert.equal(await run('serve', { spawnRefresh }), 0);
  assert.equal(await run('serve', { spawnRefresh, color: true }), 0);
  assert.deepEqual(out, [LINE, COLORED]);
  assert.equal(spawnRefresh.calls.length, 0);
  assert.equal(existsSync(lock), false);
});

test('serve prints a stale cache and starts one refresh per lock', async (t) => {
  const { file, lock, nowMs, out, run } = setup(t);
  writeCache(file, { at: nowMs - 60_000, line: LINE, colored: COLORED });
  const spawnRefresh = spy();
  assert.equal(await run('serve', { spawnRefresh }), 0);
  assert.equal(spawnRefresh.calls.length, 1);
  const [token] = spawnRefresh.calls[0];
  assert.equal(typeof token, 'string');
  assert.equal(readFileSync(lock, 'utf8'), token, 'the spawned refresh gets the token that owns the lock');
  assert.equal(holdsRefresh(file, token), true);
  assert.equal(await run('serve', { spawnRefresh }), 0);
  assert.equal(spawnRefresh.calls.length, 1, 'the lock holds back a second refresh');
  releaseRefresh(file, token);
  assert.equal(existsSync(lock), false);
  assert.equal(await run('serve', { spawnRefresh }), 0);
  assert.equal(spawnRefresh.calls.length, 2, 'a released lock allows the next refresh');
  assert.notEqual(spawnRefresh.calls[1][0], token, 'every claim gets its own token');
  assert.deepEqual(out, [LINE, LINE, LINE]);
});

test('serve prints the placeholder when there is no cache, and survives a failing spawn', async (t) => {
  const { lock, out, run } = setup(t);
  const failing = spy(forbidden('spawn a refresh'));
  assert.equal(await run('serve', { spawnRefresh: failing }), 0);
  assert.equal(failing.calls.length, 1);
  assert.equal(existsSync(lock), false, 'the lock is released when the spawn throws');
  const spawnRefresh = spy();
  assert.equal(await run('serve', { spawnRefresh }), 0);
  assert.equal(spawnRefresh.calls.length, 1);
  assert.equal(existsSync(lock), true);
  assert.deepEqual(out, [PLACEHOLDER, PLACEHOLDER]);
});

test('serve releases the lock when the spawn fails asynchronously', async (t) => {
  const { lock, out, run } = setup(t);
  const rejecting = spy(async () => {
    throw new Error('spawn failed');
  });
  assert.equal(await run('serve', { spawnRefresh: rejecting }), 0);
  assert.equal(rejecting.calls.length, 1);
  assert.equal(typeof rejecting.calls[0][0], 'string');
  assert.equal(existsSync(lock), false, 'the lock is released when the spawn rejects');
  assert.deepEqual(out, [PLACEHOLDER]);
});

test('the refresh lock belongs to the token that claimed it', (t) => {
  const { file, lock, nowMs } = setup(t);
  const token = claimRefresh(file, nowMs);
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0);
  assert.equal(claimRefresh(file, nowMs), null, 'a young lock cannot be claimed twice');
  assert.equal(holdsRefresh(file, token), true);
  for (const wrong of ['not-the-owner', '', undefined]) {
    assert.equal(holdsRefresh(file, wrong), false);
    releaseRefresh(file, wrong);
    assert.equal(existsSync(lock), true, 'a wrong token keeps the lock');
  }
  assert.equal(readFileSync(lock, 'utf8'), token);
  releaseRefresh(file, token);
  assert.equal(existsSync(lock), false);

  const first = claimRefresh(file, nowMs);
  const second = claimRefresh(file, nowMs + 10 * LOCK_MS);
  assert.equal(typeof second, 'string', 'a stale lock is taken over');
  assert.notEqual(second, first);
  assert.equal(holdsRefresh(file, first), false);
  assert.equal(holdsRefresh(file, second), true);
});

test('refresh stores the computed line privately and releases the lock', async (t) => {
  const { file, lock, nowMs, run } = setup(t);
  const token = claimRefresh(file, nowMs);
  assert.equal(typeof token, 'string');
  assert.equal(existsSync(lock), true);
  const compute = spy(async () => ({ line: LINE, colored: COLORED }));
  assert.equal(await run('refresh', { compute, token, write: forbidden('print during a refresh') }), 0);
  assert.equal(compute.calls.length, 1);
  assert.deepEqual(readCache(file), { at: nowMs, line: LINE, colored: COLORED });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).sort(), ['at', 'colored', 'line', 'v']);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  }
  assert.equal(existsSync(lock), false);
  assert.deepEqual(readdirSync(dirname(file)), [basename(file)], 'no lock or temp file is left behind');
});

test('a refresh whose token no longer holds the lock stores nothing and leaves the lock alone', async (t) => {
  const { file, nowMs, run } = setup(t);
  const token = claimRefresh(file, nowMs);
  const taken = claimRefresh(file, nowMs + 10 * LOCK_MS);
  assert.equal(typeof token, 'string');
  assert.equal(typeof taken, 'string');
  const compute = spy(async () => ({ line: LINE, colored: COLORED }));
  assert.equal(await run('refresh', { compute, token, write: forbidden('print during a refresh') }), 0);
  assert.equal(await run('refresh', { compute, write: forbidden('print during a refresh') }), 0);
  assert.equal(compute.calls.length, 2);
  assert.equal(readCache(file), null, 'the cache is not written');
  assert.equal(holdsRefresh(file, taken), true, 'the new owner keeps its lock');
});

test('a failing refresh rejects, stores nothing and still releases the lock', async (t) => {
  const { file, lock, nowMs, run } = setup(t);
  const token = claimRefresh(file, nowMs);
  assert.equal(typeof token, 'string');
  const compute = async () => {
    throw new Error('probe failed');
  };
  await assert.rejects(run('refresh', { compute, token, write: forbidden('print during a refresh') }), /probe failed/);
  assert.equal(existsSync(lock), false);
  assert.equal(readCache(file), null);
});

test('writeCache tightens an existing cache dir to 0700', SKIP_WIN32, (t) => {
  const { file, nowMs } = setup(t);
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  assert.equal(statSync(dir).mode & 0o777, 0o755);
  writeCache(file, { at: nowMs, line: LINE, colored: COLORED });
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(readCache(file), { at: nowMs, line: LINE, colored: COLORED });
});

test('readCache accepts only what writeCache wrote', (t) => {
  const file = join(tempDir(t), 'statusline.json');
  assert.equal(readCache(file), null, 'missing file');
  const entry = { v: 1, at: 5, line: LINE, colored: COLORED };
  const broken = [['invalid JSON', '{nope'], ['wrong v', JSON.stringify({ ...entry, v: 2 })], ['non-string line', JSON.stringify({ ...entry, line: 7 })]];
  for (const [what, text] of broken) {
    writeFileSync(file, text);
    assert.equal(readCache(file), null, what);
  }
  writeFileSync(file, JSON.stringify(entry));
  assert.deepEqual(readCache(file), { at: 5, line: LINE, colored: COLORED });
});

test('readStdinJson returns the piped object, or null without ever hanging', async () => {
  assert.equal(await readStdinJson(undefined), null);
  assert.equal(await readStdinJson({ isTTY: true, on: forbidden('read from a terminal') }), null);

  const chunked = stream();
  const pending = readStdinJson(chunked);
  chunked.emit('data', Buffer.from('{"a"'));
  chunked.emit('data', ':1}');
  chunked.emit('end');
  assert.deepEqual(await pending, { a: 1 });

  assert.equal(await readStdinJson(fakeStdin('[1]')), null);
  assert.equal(await readStdinJson(fakeStdin('nope')), null);

  const silent = stream();
  const started = Date.now();
  assert.equal(await readStdinJson(silent, { timeoutMs: 50 }), null);
  assert.ok(Date.now() - started < 1000, 'gives up after the timeout');
  assert.equal(silent.listenerCount('data') + silent.listenerCount('end'), 0, 'listeners are removed');
});

test('the CLI serve path prints the placeholder and spawns a detached refresh in the hook cwd', async (t) => {
  const dir = tempDir(t);
  const projectDir = join(dir, 'project');
  mkdirSync(projectDir);
  const backgroundSpawn = spawner();
  const io = { env: { XDG_CACHE_HOME: dir }, cwd: dir, backgroundSpawn };

  const hooked = await runCli(['statusline'], { ...io, stdin: hookStdin(projectDir) });
  assert.equal(hooked.code, 0);
  assert.equal(hooked.stdout, 'pgs · checking pools…\n');
  assert.equal(backgroundSpawn.calls.length, 1);
  const [, args, options] = backgroundSpawn.calls[0];
  assert.ok(args.includes('statusline'), 'runs the statusline command');
  assert.ok(args.includes('--refresh'), 'in refresh mode');
  assert.equal(options.cwd, realpathSync(projectDir));
  assert.equal(options.detached, true);
  assert.equal(options.stdio, 'ignore');
  assert.equal(typeof options.env.POOLGUYSWAG_REFRESH_TOKEN, 'string');
  assert.ok(options.env.POOLGUYSWAG_REFRESH_TOKEN.length > 0, 'the refresh child gets the lock token');
  assert.equal(options.env.XDG_CACHE_HOME, dir, 'the rest of the environment is passed on');
  assert.equal(backgroundSpawn.children[0].unref.calls.length, 1, 'unref once the child has spawned');

  const plain = await runCli(['statusline'], { ...io, stdin: fakeStdin('not json') });
  assert.equal(plain.code, 0);
  assert.equal(backgroundSpawn.calls.length, 2);
  assert.equal(backgroundSpawn.calls[1][2].cwd, realpathSync(dir));
});

test('a symlinked workspace uses the same cache file as its real path', SKIP_WIN32, async (t) => {
  const dir = tempDir(t);
  const projectDir = join(dir, 'project');
  const link = join(dir, 'link');
  const cache = join(dir, 'cache');
  mkdirSync(projectDir);
  symlinkSync(projectDir, link, 'dir');
  const backgroundSpawn = spawner();
  const io = { env: { XDG_CACHE_HOME: cache }, cwd: dir, backgroundSpawn };

  const viaLink = await runCli(['statusline'], { ...io, stdin: hookStdin(link) });
  assert.equal(viaLink.code, 0);
  assert.equal(backgroundSpawn.calls.length, 1);
  assert.equal(backgroundSpawn.calls[0][2].cwd, realpathSync(projectDir));

  const direct = await runCli(['statusline'], { ...io, stdin: hookStdin(projectDir) });
  assert.equal(direct.code, 0);
  for (const [, , options] of backgroundSpawn.calls) assert.equal(options.cwd, realpathSync(projectDir));
  assert.equal(readdirSync(join(cache, 'poolguyswag')).length, 1, 'both paths share one cache file, so one lock');
});
