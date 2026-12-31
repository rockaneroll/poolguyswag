import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runWatch } from '../src/watch-loop.mjs';
import { renderWatchFrame } from '../src/watch.mjs';
import { NOW_MS } from './helpers.mjs';

// Advance both the clock and the real watch loop's timers without waiting for a provider.
async function start(t, { demo = false, load = async () => ({ pools: [] }) } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: NOW_MS });
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true, setRawMode(raw) { this.raw = raw; }, resume() {}, pause() { this.paused = true; },
  });
  const stdout = { isTTY: true, write(chunk) { this.last = chunk; } };
  const press = (key) => stdin.emit('data', key);
  let count = 0;
  const exit = runWatch({ stdin, stdout, load: () => load(++count), decide: () => null, signals: new EventEmitter(), demo });
  t.after(() => {
    press('q');
    return exit;
  });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  await setImmediate();
  return { stdin, stdout, press, exit, advance, loads: () => count };
}

test('r fetches once and replaces the old deadline with a full interval', async (t) => {
  const { advance, press, loads } = await start(t);
  await advance(10_000);
  press('r');
  assert.equal(loads(), 2);
  await setImmediate();
  await advance(50_000);
  assert.equal(loads(), 2, 'the original timeout was cancelled');
  await advance(9_999);
  assert.equal(loads(), 2);
  await advance(1);
  assert.equal(loads(), 3);
});

test('r respects the five-second boundary after both automatic and manual fetches', async (t) => {
  const { advance, press, loads } = await start(t);
  for (const count of [1, 2]) {
    await advance(4_999);
    press('r');
    assert.equal(loads(), count);
    await advance(1);
    press('r');
    assert.equal(loads(), count + 1);
    await setImmediate();
  }
});

test('r during a slow fetch is ignored, even after five seconds, and never queued', async (t) => {
  const pending = Promise.withResolvers();
  const { advance, press, loads } = await start(t, { load: () => pending.promise });
  await advance(6_000);
  press('r');
  assert.equal(loads(), 1);
  pending.resolve({ pools: [] });
  await setImmediate();
  press('r');
  await advance(5_000);
  assert.equal(loads(), 1);
  press('r');
  assert.equal(loads(), 2);
});

test('a failed manual refresh also starts the cooldown and schedules a retry', async (t) => {
  const load = async () => { throw new Error('offline'); };
  const { advance, press, loads, stdout } = await start(t, { load });
  await advance(5_000);
  press('r');
  await setImmediate();
  assert.match(stdout.last, /refresh failed: offline/);
  await advance(4_000);
  press('r');
  assert.equal(loads(), 2);
  await advance(56_000);
  assert.equal(loads(), 3, 'ignored keys do not postpone the retry');
});

for (const [name, key] of [['q', 'q'], ['Ctrl-C', '\u0003']]) {
  test(name + ' restores the terminal during a manual refresh', async (t) => {
    const pending = Promise.withResolvers();
    const load = async (count) => count === 1 ? { pools: [] } : pending.promise;
    const { advance, press, exit, stdin, stdout, loads } = await start(t, { load });
    await advance(5_000);
    press('r');
    await advance(60_000);
    press('r');
    assert.equal(loads(), 2);
    press(key);
    assert.equal(await exit, 0);
    pending.resolve({ pools: [] });
    await setImmediate();
    await advance(60_000);
    assert.equal(loads(), 2);
    assert.equal(stdin.raw, false);
    assert.equal(stdin.paused, true);
    assert.equal(stdin.listenerCount('data'), 0);
    assert.equal(stdout.last, '\u001b[?25h\u001b[?1049l');
  });
}

test('demo accepts r without starting automatic fetches', async (t) => {
  const { advance, press, loads } = await start(t, { demo: true });
  await advance(5_000);
  press('r');
  await setImmediate();
  await advance(60_000);
  assert.equal(loads(), 2);
});

test('the watch header keeps both keys visible at narrow widths, even with color', () => {
  for (const width of [10, 15, 18, 24, 30, 35, 40, 80]) {
    for (const color of [false, true]) {
      const frame = renderWatchFrame({ width, height: 3, color, demo: true, fetchedAt: NOW_MS });
      const lines = frame.map((line) => line.replace(/\u001b\[[0-9;]*m/g, ''));
      for (const line of lines) assert.ok(line.length <= width, line);
      assert.match(lines.at(-1), /^Route /);
      assert.match(lines.slice(0, -1).join('\n'), /r refresh( · |\n)q quit/);
      if (width >= 18) assert.match(lines[0], /r refresh · q quit/);
    }
  }
});
