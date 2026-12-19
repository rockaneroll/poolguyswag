// pgs statusline: the cache folder guard, the stdin size limit, and the freshness recheck after the lock.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  PLACEHOLDER, cacheFile, readStdinJson, runStatusline, writeCache,
} from '../src/statusline.mjs';
import { forbidden, tempDir } from './helpers.mjs';

const LINE = 'pgs → Codex · Codex 5h 12% used / 88% left';
const COLORED = 'pgs → [96;1mCodex[0m · Codex 5h [32m12% used[0m / 88% left';

function spawner() {
  const fn = () => {
    const child = Object.assign(new EventEmitter(), { unref() {} });
    fn.children.push(child);
    process.nextTick(() => child.emit('spawn'));
    return child;
  };
  fn.children = [];
  return fn;
}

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

test('serve: a symlinked cache dir is rejected, so the placeholder is printed and nothing behind the link is touched', { skip: process.platform === 'win32' }, async (t) => {
  const tmp = tempDir(t);
  const target = join(tmp, 'target');
  mkdirSync(target);
  chmodSync(target, 0o755);
  const xdg = join(tmp, 'xdg');
  mkdirSync(xdg);
  symlinkSync(target, join(xdg, 'poolguyswag'));
  const file = cacheFile({ env: { XDG_CACHE_HOME: xdg }, key: 'k' });
  const nowMs = Date.now();
  const out = [];
  const spawnRefresh = spawner();
  const assertUntouched = () => {
    assert.equal(statSync(target).mode & 0o777, 0o755, 'the link target keeps its mode');
    assert.deepEqual(readdirSync(target), [], 'nothing is written through the link');
  };

  const code = await runStatusline({
    mode: 'serve', file, now: () => new Date(nowMs), compute: forbidden('compute a line'),
    write: (text) => out.push(text), spawnRefresh,
  });

  assert.equal(code, 0);
  assert.equal(out.join('').replace(/\n$/, ''), PLACEHOLDER);
  assert.equal(spawnRefresh.children.length, 0, 'no refresh is spawned');
  assertUntouched();

  await assert.rejects(async () => writeCache(file, { at: nowMs, line: 'never stored' }));
  assertUntouched();
});

test('readStdinJson: a payload longer than maxBytes is rejected, exactly maxBytes is still parsed', async () => {
  const exact = '{"a":1234567890}';
  const oversized = '{"a":12345678901}';
  assert.equal(Buffer.byteLength(exact), 16);
  assert.equal(Buffer.byteLength(oversized), 17);
  assert.deepEqual(JSON.parse(oversized), { a: 12345678901 }, 'the oversized payload is valid JSON');
  const streamOf = (chunk) => {
    const stream = new PassThrough();
    stream.end(chunk);
    return stream;
  };

  assert.equal(await readStdinJson(streamOf(oversized), { maxBytes: 16 }), null);
  assert.deepEqual(await readStdinJson(streamOf(exact), { maxBytes: 16 }), { a: 1234567890 });
});

test('serve: freshness is rechecked with a fresh clock reading after the lock is acquired', async (t) => {
  const { file, lock, nowMs, run } = setup(t);
  // 10 s in the future is beyond the clock-skew allowance, so the first check claims the lock.
  writeCache(file, { at: nowMs + 10_000, line: LINE, colored: COLORED });
  let reads = 0;
  // By the second reading the entry is only 1 s ahead: within the skew, so it counts as fresh.
  const now = () => {
    reads += 1;
    return new Date(reads === 1 ? nowMs : nowMs + 9_000);
  };
  const spawnRefresh = spawner();

  await run('serve', { now, spawnRefresh });

  assert.ok(reads >= 2, 'the clock is read again for the recheck');
  assert.equal(spawnRefresh.children.length, 0, 'no refresh is spawned for a cache that turned out fresh');
  assert.equal(existsSync(lock), false, 'the lock is released');
});
test('readCache: a valid entry behind a symlinked cache dir, or a symlinked cache file, is rejected and serve prints the placeholder', { skip: process.platform === 'win32' }, async (t) => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { basename, dirname } = await import('node:path');
  const { readCache } = await import('../src/statusline.mjs');

  const nowMs = Date.now();
  const json = JSON.stringify({ v: 1, at: nowMs, line: LINE, colored: COLORED });

  // Control: the very same JSON in a normal (real, private, user-owned) cache dir IS accepted.
  const normalFile = cacheFile({ env: { XDG_CACHE_HOME: tempDir(t) }, key: 'k' });
  mkdirSync(dirname(normalFile), { recursive: true, mode: 0o700 });
  writeFileSync(normalFile, json, { mode: 0o600 });
  const accepted = await readCache(normalFile);
  assert.ok(accepted, 'the entry is valid: it is accepted from a normal cache dir');
  assert.equal(accepted.line, LINE);
  assert.equal(accepted.colored, COLORED);

  // The cache dir is a symlink to a dir that holds the same valid entry.
  const tmp = tempDir(t);
  const target = join(tmp, 'target');
  mkdirSync(target, { mode: 0o700 });
  const xdg = join(tmp, 'xdg');
  mkdirSync(xdg);
  symlinkSync(target, join(xdg, 'poolguyswag'));
  const file = cacheFile({ env: { XDG_CACHE_HOME: xdg }, key: 'k' });
  const planted = join(target, basename(file));
  writeFileSync(planted, json, { mode: 0o600 });
  assert.equal(readFileSync(file, 'utf8'), json, 'the entry is reachable through the link');
  const direct = await readCache(planted);
  assert.ok(direct, 'the planted entry is accepted when read via its real dir');
  assert.equal(direct.line, LINE);

  assert.equal(await readCache(file), null, 'a symlinked cache dir is rejected');

  const before = readdirSync(target).sort();
  const out = [];
  const code = await runStatusline({
    mode: 'serve', file, now: () => new Date(nowMs), compute: forbidden('compute a line'),
    write: (text) => out.push(text), spawnRefresh: spawner(),
  });
  const printed = out.join('');

  assert.equal(code, 0);
  assert.equal(printed.replace(/\n$/, ''), PLACEHOLDER);
  assert.ok(!printed.includes(LINE), 'the cached line behind the link is never printed');
  assert.ok(!printed.includes(COLORED), 'the colored cached line behind the link is never printed');
  assert.deepEqual(readdirSync(target).sort(), before, 'nothing new is written through the link');
  assert.equal(readFileSync(planted, 'utf8'), json, 'the entry behind the link is left as is');

  // A real cache dir, but the cache file itself is a symlink to a valid cache file.
  const linkedFile = cacheFile({ env: { XDG_CACHE_HOME: tempDir(t) }, key: 'k' });
  mkdirSync(dirname(linkedFile), { recursive: true, mode: 0o700 });
  symlinkSync(normalFile, linkedFile);
  assert.equal(readFileSync(linkedFile, 'utf8'), json, 'the file link resolves to the valid entry');
  assert.equal(await readCache(linkedFile), null, 'a symlinked cache file is rejected');
});
