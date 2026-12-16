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
