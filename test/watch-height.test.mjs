import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { collectPools } from '../src/probes/index.mjs';
import { runWatch } from '../src/watch-loop.mjs';
import { renderWatchFrame } from '../src/watch.mjs';
import { NOW, NOW_MS } from './helpers.mjs';

const pools = await collectPools({ demo: true, deps: { now: NOW } });
const decision = { type: 'code', chosen: { poolId: 'claude-api' } };
const demo = { pools, decision, now: NOW_MS, fetchedAt: NOW_MS, demo: true, width: 80 };
const plain = (text) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

test('short watch frames keep the route and count hidden pools, not individual meters', () => {
  const full = renderWatchFrame(demo);
  for (const height of [4, 6, 10, 40]) {
    const lines = renderWatchFrame({ ...demo, height });
    assert.ok(lines.length <= height, `${lines.length} lines for ${height} rows`);
    assert.match(lines[0], /^pgs watch/);
    assert.ok(lines.some((line) => line.startsWith('Route  code → Claude API credits')));
    if (height === 10) assert.deepEqual(lines, full.filter(Boolean));
    if (height === 40) assert.deepEqual(lines, full);
  }
  const short = renderWatchFrame({ ...demo, height: 6 }).join('\n');
  assert.match(short, /74% used/);
  assert.match(short, /41% used/);
  assert.doesNotMatch(short, /Codex Plus/);
  assert.match(short, /\+3 more/);
  assert.deepEqual(renderWatchFrame({ ...demo, height: 0 }), full);
});

test('even with a wrapped header and a refresh failure, the route wins the last row', () => {
  const frame = (height) => renderWatchFrame({ ...demo, height, width: 35, color: true, error: 'boom' }).map(plain);
  assert.match(frame(1).join('\n'), /^Route [^\n]+$/);
  assert.match(frame(2).join('\n'), /^Route [^\n]+\n! refresh failed: boom/);
  const lines = frame(3);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^pgs watch/);
  assert.match(lines[1], /^Route /);
  assert.match(lines[2], /refresh failed: boom/);
});

test('the first load failure fits inside the frame even without any data', async () => {
  const stdin = new EventEmitter();
  const stdout = { isTTY: true, columns: 80, rows: 3, write: (chunk) => { stdout.text = plain(chunk); } };
  const load = async () => { throw new Error('offline'); };
  const exit = runWatch({ load, decide: () => null, stdout, stdin, demo: true });
  await new Promise((resolve) => setImmediate(resolve));
  const frame = stdout.text;
  stdin.emit('data', 'q');
  await exit;
  assert.equal(frame.split('\n').length, 3);
  assert.match(frame, /Route  no eligible pool/);
  assert.match(frame, /refresh failed: offline \(no data yet\)/);
});

test('watch uses the current terminal height on resize and ignores rows on a pipe', async () => {
  const load = async () => ({ pools, now: NOW_MS });
  const options = { load, decide: () => decision, demo: true, now: () => new Date(NOW_MS) };
  const stdin = new EventEmitter();
  const stdout = Object.assign(new EventEmitter(), { isTTY: true, columns: 80, rows: 6 });
  let text;
  stdout.write = (chunk) => { text = plain(chunk); };
  const exit = runWatch({ ...options, stdout, stdin });
  await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.match(text, /\+3 more/);
    stdout.rows = 40;
    stdout.emit('resize');
    assert.equal(text, renderWatchFrame(demo).join('\n'));
    stdout.rows = 1;
    stdout.emit('resize');
    assert.match(text, /^Route [^\n]+$/);
  } finally {
    stdin.emit('data', 'q');
    await exit;
  }
  stdout.isTTY = false;
  await runWatch({ ...options, stdout });
  assert.equal(text, `${renderWatchFrame(demo).join('\n')}\n`);
});
