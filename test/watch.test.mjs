// pgs watch: interval parsing, frame layout at every width, masking, and terminal lifecycle on a fake TTY.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { collectPools } from '../src/probes/index.mjs';
import { plan } from '../src/router.mjs';
import { runWatch } from '../src/watch-loop.mjs';
import { parseInterval, renderWatchFrame } from '../src/watch.mjs';
import { DAY, NOW, NOW_MS, credits, fakeKey, runCli } from './helpers.mjs';

const ESC = '\u001b';
const ENTER = `${ESC}[?1049h${ESC}[?25l`;
const LEAVE = `${ESC}[?25h${ESC}[?1049l`;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const WIDTHS = [10, 15, 20, 40, 59, 60, 79, 80, 120];
/** "Claude API credits" is clipped in the 80-column table, so it is asserted via the Route and burn-first lines. */
const DEMO_LABELS = ['Claude Max plan', 'Codex Plus', 'DeepSeek'];
const REMOVED_LABELS = ['Opus weekly', 'Codex credits', 'Codex reset credits'];

const visible = (text) => [...text.replace(ANSI, '')].length;
const count = (text, piece) => text.split(piece).length - 1;
const decide = (pools, config, now) => plan({ task: 'pgs watch', type: 'code', complexity: 'normal', pools, config, now, allowReserve: false });

/** A deep mask that replaces `secret` with "<redacted>" in every string it is given. */
const redact = (secret) => function mask(value) {
  if (typeof value === 'string') return value.split(secret).join('<redacted>');
  if (Array.isArray(value)) return value.map(mask);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item)]));
  return value;
};

/** The demo pools, default config and pinned clock: what `load` resolves to. */
async function demo() {
  const pools = await collectPools({ demo: true, deps: { now: NOW } });
  const config = await resolveConfig(undefined);
  return { pools, config, now: new Date(NOW_MS) };
}

async function settle(turns = 5) {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** stdout/stdin/timers/signals stand-ins. Timers record handles and clears; they only fire through `timers.fire`. */
function fakeTerminal(tty) {
  const stdout = Object.assign(new EventEmitter(), { isTTY: tty, columns: 80, text: '' });
  stdout.write = (chunk) => {
    stdout.text += String(chunk);
    return true;
  };
  const stdin = Object.assign(new EventEmitter(), { isTTY: tty, rawModes: [], calls: [] });
  stdin.setRawMode = (flag) => {
    stdin.rawModes.push(flag);
    return stdin;
  };
  for (const name of ['setEncoding', 'resume', 'pause']) {
    stdin[name] = (...args) => {
      stdin.calls.push([name, ...args]);
      return stdin;
    };
  }
  const created = [];
  const cleared = [];
  const start = (kind) => (fn, ms) => {
    const handle = { kind, fn, ms, fired: false, ref: () => handle, unref: () => handle };
    created.push(handle);
    return handle;
  };
  const clear = (handle) => {
    if (handle) cleared.push(handle);
  };
  /** Run a recorded callback the way the real timer would; a fired timeout needs no clearing. */
  const fire = (handle) => {
    if (handle.kind === 'timeout') handle.fired = true;
    return handle.fn();
  };
  const timers = { setInterval: start('interval'), clearInterval: clear, setTimeout: start('timeout'), clearTimeout: clear, created, cleared, fire };
  return { stdout, stdin, timers, signals: new EventEmitter() };
}

/**
 * Start runWatch on a fake terminal and let the first frame land. `exit` is the pending exit code,
 * `exits` records every onExit call, and `hold()` makes later loads wait until the returned release runs.
 */
async function startWatch({ tty = true, failFirst = false } = {}) {
  const term = fakeTerminal(tty);
  const view = await demo();
  const exits = [];
  let loads = 0;
  let gate = null;
  const load = async () => {
    loads += 1;
    if (failFirst && loads === 1) throw new Error('boom');
    if (gate) await gate;
    return view;
  };
  const hold = () => {
    let release;
    gate = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      gate = null;
      release();
    };
  };
  const exit = runWatch({
    load, decide, stdout: term.stdout, stdin: term.stdin, color: false, intervalS: 60, demo: false,
    now: () => new Date(NOW_MS), timers: term.timers, signals: term.signals,
    onExit: (code) => exits.push({ code, restored: term.stdout.text.endsWith(LEAVE) }),
  });
  await settle();
  return { ...term, exit, exits, hold, loads: () => loads };
}

function assertRestored({ stdout, stdin, timers, signals }) {
  assert.ok(stdout.text.endsWith(LEAVE), 'the last thing written restores the screen and cursor');
  assert.equal(count(stdout.text, LEAVE), 1, 'restored exactly once');
  assert.deepEqual(stdin.rawModes, [true, false]);
  assert.deepEqual(stdin.calls.at(-1), ['pause']);
  const leaked = timers.created.filter((handle) => !handle.fired && !timers.cleared.includes(handle));
  assert.deepEqual(leaked.map((handle) => handle.kind), [], 'every timer is cleared');
  assert.equal(stdin.listenerCount('data'), 0);
  assert.equal(stdin.listenerCount('error'), 0);
  assert.equal(signals.listenerCount('SIGINT'), 0);
  assert.equal(stdout.listenerCount('resize'), 0);
  assert.equal(stdout.listenerCount('error'), 0);
}

test('watch --demo prints one plain frame when stdout is not a terminal', async () => {
  const { code, stdout } = await runCli(['watch', '--demo']);
  assert.equal(code, 0);
  assert.equal(stdout.includes(ESC), false, 'no escape sequences at all');
  const expected = [
    ...DEMO_LABELS, 'demo data', '74% used', '26% left', '41% used', '12% used', '88% left', 'CN¥150.00 left',
    'Route  code → Claude API credits', '! burn first: Claude API credits: $80.00 left',
  ];
  for (const text of expected) assert.ok(stdout.includes(text), text);
  for (const text of REMOVED_LABELS) assert.equal(stdout.includes(text), false, `${text} is no longer a demo pool`);
  const alerts = stdout.split('\n').filter((line) => line.trimStart().startsWith('!'));
  assert.equal(alerts.length, 1, 'only the expiring credit is a burn-first hint');

  const key = fakeKey();
  const withKey = await runCli(['watch', '--demo'], { env: { DEEPSEEK_API_KEY: key } });
  assert.equal(withKey.code, 0);
  assert.equal((withKey.stdout + withKey.stderr).includes(key), false);
});

test('parseInterval accepts seconds and minutes within bounds and rejects the rest', async () => {
  assert.equal(parseInterval('30'), 30);
  assert.equal(parseInterval('30s'), 30);
  assert.equal(parseInterval('2m'), 120);
  assert.equal(parseInterval(undefined), 60);
  for (const bad of ['0', 'abc', '-5', '4', '3601', '1.5']) {
    assert.throws(() => parseInterval(bad), (error) => error?.constructor?.name === 'UsageError', bad);
  }
  const { code } = await runCli(['watch', '--demo', '--interval', 'abc']);
  assert.equal(code, 2);
});

test('frames fit every width, down to 10 columns, with and without color', async () => {
  const { pools, config, now } = await demo();
  const decision = decide(pools, config, now);
  for (const width of WIDTHS) {
    for (const color of [true, false]) {
      const lines = renderWatchFrame({ pools, decision, now, width, color, demo: true });
      assert.ok(Array.isArray(lines) && lines.length > 0);
      for (const line of lines) {
        assert.ok(visible(line) <= width, `width ${width}, color ${color}: ${JSON.stringify(line)}`);
      }
      const text = lines.join('\n');
      if (!color) {
        assert.equal(text.includes(ESC), false, `width ${width}: no escapes without color`);
      } else if (width >= 80) {
        assert.ok(text.includes(`${ESC}[96`), `width ${width}: bright cyan header`);
        assert.ok(text.includes(`${ESC}[32`), `width ${width}: green for calm meters`);
      }
    }
  }
});

test('pool labels and recommendation text are masked before they reach the frame', () => {
  const key = fakeKey();
  const pools = [credits('team', 80, 2 * DAY, { label: `Team ${key}` })];
  const decision = { type: 'code', chosen: null, recommendation: `Nothing can run this; rotate ${key} first` };
  for (const width of [10, 15, 80, 120]) {
    for (const color of [true, false]) {
      const lines = renderWatchFrame({ pools, decision, now: NOW_MS, width, color, mask: redact(key) });
      const text = lines.join('\n').replace(ANSI, '');
      assert.equal(text.includes(key), false, `width ${width}: the secret never reaches the frame`);
      assert.equal(text.includes(key.slice(0, 8)), false, `width ${width}: not even a clipped piece of it`);
      for (const line of lines) assert.ok(visible(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
      if (width < 80) continue;
      assert.ok(text.includes('<redacted>'), `width ${width}: the mask output is shown instead`);
      assert.ok(text.split('\n').some((line) => line.startsWith('Team <redacted>')), `width ${width}: masked label`);
      assert.ok(text.includes('Route  no eligible pool'));
      assert.ok(text.includes('rotate <redacted> first'), `width ${width}: masked recommendation`);
    }
  }
});

const QUITS = [
  ['q', (term) => term.stdin.emit('data', 'q')],
  ['ctrl-c', (term) => term.stdin.emit('data', '\u0003')],
  ['SIGTERM', (term) => term.signals.emit('SIGTERM')],
];

for (const [name, quit] of QUITS) {
  test(`watch draws on the alternate screen, restores the terminal and then calls onExit(0) on ${name}`, async () => {
    const term = await startWatch();
    assert.ok(term.stdout.text.startsWith(ENTER), 'alternate screen, cursor hidden');
    assert.ok(term.stdout.text.includes('Route  code → Claude API credits'));
    assert.deepEqual(term.exits, [], 'onExit is not called while the loop runs');
    quit(term);
    assert.equal(await term.exit, 0);
    assertRestored(term);
    assert.deepEqual(term.exits, [{ code: 0, restored: true }], 'onExit runs once, with 0, after the restore sequence');
  });
}

for (const stream of ['stdin', 'stdout']) {
  test(`a ${stream} 'error' restores the terminal and rejects with that error`, async () => {
    const term = await startWatch();
    assert.ok(term.stdout.text.startsWith(ENTER));
    const failure = new Error(`${stream} went away`);
    term[stream].emit('error', failure);
    await assert.rejects(term.exit, (error) => error === failure);
    assertRestored(term);
    assert.equal(count(term.stdout.text, LEAVE), 1, 'the leave sequence is written once');
    assert.equal(term.stdin.rawModes.at(-1), false, 'raw mode is off');
    assert.deepEqual(term.exits, [], 'onExit is only for a clean quit');
  });
}

test('the refetch timer loads again, and only one load is ever in flight', async () => {
  const term = await startWatch();
  const timeouts = () => term.timers.created.filter((handle) => handle.kind === 'timeout');
  assert.equal(term.loads(), 1);
  assert.equal(timeouts().length, 1, 'one refetch is scheduled after the first load');
  assert.equal(timeouts()[0].ms, 60_000);

  const release = term.hold();
  term.timers.fire(timeouts()[0]);
  await settle();
  assert.equal(term.loads(), 2, 'the refetch callback loads a second time');
  // The callback itself has no re-entrancy guard: the loop stays single-flight because the next
  // refetch timer is only armed once the pending load has settled. So that is what is asserted
  // here, rather than invoking the same callback twice (which a real timer never does).
  assert.equal(timeouts().length, 1, 'no further refetch is scheduled while a load is pending');
  const interval = term.timers.created.find((handle) => handle.kind === 'interval');
  term.timers.fire(interval);
  await settle();
  assert.equal(term.loads(), 2, 'a redraw tick never starts a load');

  release();
  await settle();
  assert.equal(term.loads(), 2, 'settling does not load again by itself');
  assert.equal(timeouts().length, 2, 'the next refetch is scheduled once the load has settled');
  assert.equal(timeouts()[1].ms, 60_000);

  term.stdin.emit('data', 'q');
  assert.equal(await term.exit, 0);
  assertRestored(term);
});

test("a stdout 'resize' redraws the frame at the new width", async () => {
  const term = await startWatch();
  const before = term.stdout.text.length;
  term.stdout.columns = 40;
  term.stdout.emit('resize');
  assert.ok(term.stdout.text.length > before, 'the output grows by one redraw');
  const redraw = term.stdout.text.slice(before);
  assert.ok(redraw.startsWith(`${ESC}[H`), 'the redraw starts from the top-left corner');
  assert.ok(redraw.includes('Route  code → Claude API credits'));
  for (const line of redraw.split('\n')) assert.ok(visible(line) <= 40, JSON.stringify(line));
  assert.equal(term.loads(), 1, 'a resize redraws without loading');
  term.stdin.emit('data', 'q');
  assert.equal(await term.exit, 0);
  assertRestored(term);
});

test('a failed refresh is shown in the frame and quitting still restores the terminal', async () => {
  const term = await startWatch({ failFirst: true });
  assert.ok(term.stdout.text.startsWith(ENTER));
  assert.ok(term.stdout.text.includes('refresh failed: boom'));
  term.stdin.emit('data', 'q');
  assert.equal(await term.exit, 0);
  assertRestored(term);
  assert.deepEqual(term.exits, [{ code: 0, restored: true }]);
});

test('watch without a terminal writes exactly one frame and returns', async () => {
  const term = await startWatch({ tty: false });
  assert.equal(await term.exit, 0);
  assert.equal(term.loads(), 1);
  assert.equal(count(term.stdout.text, 'Route  code → Claude API credits'), 1, 'exactly one frame');
  assert.equal(term.stdout.text.includes(`${ESC}[?`), false, 'no alternate screen or cursor sequences');
  assert.deepEqual(term.timers.created, [], 'no timers for a single frame');
});

test('watch: the route is recomputed on every redraw, without reloading', async () => {
  const term = fakeTerminal(true);
  const view = await demo();
  const home = `${ESC}[H`;
  const route = 'Route  code → Claude API credits';
  let clock = NOW_MS;
  let loads = 0;
  const load = async () => { loads += 1; return view; };
  const exit = runWatch({
    load, decide, stdout: term.stdout, stdin: term.stdin, color: false, intervalS: 60, demo: true,
    now: () => new Date(clock), timers: term.timers, signals: term.signals, onExit: () => {},
  });
  await settle();
  assert.ok(term.stdout.text.includes(ENTER), 'the watch entered the alternate screen');
  assert.ok(term.stdout.text.includes(route), 'the unexpired credits pool is the first route');

  clock = NOW_MS + 14 * DAY; // one day past the "Claude API credits" expiry
  const drawn = count(term.stdout.text, home);
  const tick = term.timers.created.find((handle) => /interval/i.test(String(handle.kind)) && !term.timers.cleared.includes(handle));
  assert.ok(tick, 'the redraw tick is a recorded interval');
  // timers.fire is given the recorded handle, then its kind; stop as soon as the tick has redrawn.
  for (const target of [tick, tick.kind]) {
    if (count(term.stdout.text, home) > drawn) break;
    await Promise.resolve().then(() => term.timers.fire(target)).catch(() => {});
    await settle();
  }
  const text = term.stdout.text;
  assert.ok(count(text, home) > drawn, 'the tick drew a new frame');
  assert.ok(!text.slice(text.lastIndexOf(home)).includes(route), 'an expired pool is no longer the route');
  assert.equal(loads, 1, 'demo data is loaded once; redraws never refetch');
  term.stdin.emit('data', 'q');
  await exit;
  assert.ok(term.stdout.text.endsWith(LEAVE), 'quitting restores the screen and cursor');
});

test('watch: a failed first load says "no data yet", not "showing last data"', async () => {
  const watch = await startWatch({ failFirst: true });
  assert.ok(watch.stdout.text.includes('refresh failed: boom (no data yet)'));
  assert.ok(!watch.stdout.text.includes('showing last data'));
  watch.stdin.emit('data', 'q');
  await watch.exit;
  assertRestored(watch);
});
