// Plan limits Claude Code hands to `pgs statusline`: what is stored, and when the Claude probe falls back to it.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { limitsFile, readClaudeLimits, saveClaudeLimits } from '../src/claude-limits.mjs';
import { NO_PLAN_LIMITS } from '../src/probes/claude.mjs';
import { DAY, HOUR, MIN, NOW, NOW_MS, at, fixture, runCli, spawnPrinting, tempDir } from './helpers.mjs';

const usage = fixture('claude-usage');
const SKIP_WIN32 = { skip: process.platform === 'win32' };
const seconds = (offsetMs) => (NOW_MS + offsetMs) / 1000;
const raw = (used, resetsIn) => ({ used_percentage: used, resets_at: seconds(resetsIn) });
const payload = (fiveHour, sevenDay) => ({ rate_limits: { five_hour: fiveHour, seven_day: sevenDay } });
const TYPICAL = payload(raw(23.5, 2 * HOUR), raw(41.2, 3 * DAY));

function setup(t) {
  const dir = tempDir(t);
  const env = { XDG_CACHE_HOME: dir };
  const file = limitsFile({ env });
  const save = (json, offsetMs = 0) => saveClaudeLimits(file, json, NOW_MS + offsetMs);
  const read = (offsetMs = 0) => readClaudeLimits(file, NOW_MS + offsetMs);
  return { dir, env, file, save, read };
}

const stdinWith = (json) => {
  const stdin = new PassThrough();
  stdin.end(JSON.stringify(json));
  return stdin;
};
/** A claude CLI whose /usage prints `name` from the fixtures. */
const claudeCli = (name) => ({ which: (bin) => (bin === 'claude' ? '/opt/fake/bin/claude' : null), spawn: spawnPrinting({ stdout: JSON.stringify(usage[name].stdout) }) });
const noSpawn = () => ({ unref() {} });

test('both windows are stored privately and read back', (t) => {
  const { file, save, read } = setup(t);
  assert.equal(read(), null, 'nothing stored yet');
  save({ ...TYPICAL, session_id: 'private-session', cwd: '/opt/private-project' });
  assert.deepEqual(read(4 * MIN), {
    at: NOW_MS,
    session: { usedPercent: 23.5, resetsAt: at(2 * HOUR) },
    week: { usedPercent: 41.2, resetsAt: at(3 * DAY) },
  });
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private/, 'only the limits are stored');
  assert.deepEqual(readdirSync(dirname(file)), [basename(file)], 'no temp file is left behind');
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  }
});

test('missing or invalid windows are dropped, never guessed', (t) => {
  const { file, save, read } = setup(t);
  const bad = [
    undefined, null, 'x', {}, raw(null, HOUR), raw('23', HOUR), raw(-1, HOUR), raw(100.1, HOUR), raw(4200, HOUR), { used_percentage: 5 }, { used_percentage: 5, resets_at: null },
    raw(5, -MIN), raw(5, 0), { used_percentage: 5, resets_at: NOW_MS + HOUR }, raw(5, 6 * HOUR),
  ];
  for (const window of bad) save(payload(window, undefined));
  for (const json of [null, {}, { rate_limits: null }, { rate_limits: 'x' }, { rate_limits: { spend_limit: raw(5, HOUR) } }]) save(json);
  assert.equal(existsSync(file), false, 'nothing valid, nothing written');

  save(payload(bad[4], raw(41, DAY)));
  assert.deepEqual(read(), { at: NOW_MS, week: { usedPercent: 41, resetsAt: at(DAY) } });
});

test('a window is dropped once it has reset, and any number once it is too old', (t) => {
  const { save, read } = setup(t);
  save(TYPICAL);
  assert.deepEqual(Object.keys(read(2 * HOUR)), ['at', 'week']);
  assert.ok(read(5 * HOUR));
  assert.equal(read(5 * HOUR + 1), null);
  assert.equal(read(-10 * MIN), null, 'written in the future: not trusted');
});

test('an idle session cannot lower the usage a busy session reported for the same window', (t) => {
  const { save, read } = setup(t);
  save(payload(raw(80, 2 * HOUR), raw(50, 3 * DAY)));
  save(payload({ ...raw(40, 2 * HOUR), resets_at: seconds(2 * HOUR) + 1 }, raw(55, 3 * DAY)), MIN);
  assert.equal(read(MIN).session.usedPercent, 80);
  assert.equal(read(MIN).week.usedPercent, 55);
  assert.equal(read(MIN).at, NOW_MS, 'the age is that of the oldest number shown');

  save(payload(raw(3, 4 * HOUR), undefined), 2 * MIN);
  assert.equal(read(2 * MIN).session.usedPercent, 3, 'another window replaces the old one');
  assert.equal(read(2 * MIN).week.usedPercent, 55, 'an absent window keeps what is known');
});

test('a number too old to show still stops a lower one from looking fresh', (t) => {
  const { save, read } = setup(t);
  save(payload(undefined, raw(80, 3 * DAY)));
  save(payload(undefined, raw(40, 3 * DAY)), 5 * HOUR + MIN);
  assert.equal(read(5 * HOUR + 2 * MIN), null, 'neither the old 80% nor the lower 40% is shown');
  save(payload(undefined, raw(100, 3 * DAY)), 5 * HOUR + 3 * MIN);
  assert.equal(read(5 * HOUR + 3 * MIN).week.usedPercent, 100);
});

test('each CLAUDE_CONFIG_DIR has its own numbers', () => {
  const file = (env) => limitsFile({ env: { XDG_CACHE_HOME: '/opt/cache', ...env } });
  assert.equal(file({}), file({}));
  assert.notEqual(file({}), file({ CLAUDE_CONFIG_DIR: '/opt/work' }));
  assert.equal(file({ CLAUDE_CONFIG_DIR: '/opt/work' }).includes('work'), false);
});

test('a damaged or symlinked file is ignored, and a failed write never throws', SKIP_WIN32, (t) => {
  const { dir, file, save, read } = setup(t);
  save(TYPICAL);
  const good = readFileSync(file, 'utf8');
  for (const text of ['{nope', 'null', '[]', '{"v":2}', good.replace('"v":1', '"v":9')]) {
    writeFileSync(file, text);
    assert.equal(read(), null, text.slice(0, 10));
  }
  const target = join(dir, 'target');
  mkdirSync(target);
  chmodSync(target, 0o755);
  symlinkSync(target, join(dir, 'link'));
  const linked = join(dir, 'link', basename(file));
  assert.doesNotThrow(() => saveClaudeLimits(linked, TYPICAL, NOW_MS));
  assert.deepEqual(readdirSync(target), []);
  writeFileSync(join(target, basename(file)), good);
  assert.equal(readClaudeLimits(linked, NOW_MS), null);
});

test('statusline stores the limits; budget, plan, watch data and mcp use them, labelled with their age', async (t) => {
  const { env } = setup(t);
  const line = await runCli(['statusline'], { env, stdin: stdinWith(TYPICAL), backgroundSpawn: noSpawn });
  assert.deepEqual([line.code, line.stderr], [0, '']);

  const later = new Date(NOW_MS + 4 * MIN);
  const run = (argv, extra) => runCli(argv, { env, now: later, deps: claudeCli('costSummaryOnly'), ...extra });
  const json = JSON.parse((await run(['budget', '--json'])).stdout);
  const plan = json.pools.find((p) => p.id === 'claude-plan');
  assert.deepEqual(plan.probe, { ok: true });
  assert.equal(plan.source, 'reported');
  assert.equal(plan.checkedAt, new Date(NOW_MS).toISOString(), 'the time Claude Code reported it, not now');
  assert.deepEqual(plan.meters.map((m) => [m.id, m.usedPercent, m.resetsAt]), [['five_hour', 23.5, at(2 * HOUR)], ['seven_day', 41.2, at(3 * DAY)]]);
  assert.match(plan.note, /reported .* 4m ago/);

  const squash = (text) => text.replace(/\s+/g, ' ');
  assert.match(squash((await run(['budget'])).stdout), /Claude plan: .*reported .* 4m ago/);
  const decision = JSON.parse((await run(['plan', 'x', '--json'])).stdout);
  assert.equal(decision.chosen.poolId, 'claude-plan');
  assert.ok(decision.warnings.some((w) => /reported .* 4m ago/.test(w)), 'plan says the numbers are not live');

  const messages = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { id: 2, method: 'tools/call', params: { name: 'pgs_budget', arguments: {} } },
  ];
  const stdin = new PassThrough();
  stdin.end(messages.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''));
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on('data', (chunk) => chunks.push(chunk));
  const { main } = await import('../src/cli.mjs');
  await main(['mcp'], { env, now: later, cwd: tempDir(t), home: tempDir(t), stdin, stdout, stderr: new PassThrough(), deps: { ...claudeCli('costSummaryOnly'), env, now: () => later, fetch: () => { throw new Error('no network'); } } });
  const reply = JSON.parse(Buffer.concat(chunks).toString('utf8').trim().split('\n').at(-1));
  const viaMcp = JSON.parse(reply.result.content[0].text).pools.find((p) => p.id === 'claude-plan');
  assert.deepEqual([viaMcp.source, viaMcp.meters[0].usedPercent], ['reported', 23.5]);
});

test('watch shows where stored limits come from', async () => {
  const { renderWatchFrame } = await import('../src/watch.mjs');
  const pool = { id: 'claude-plan', label: 'Claude plan', provider: 'claude', kind: 'subscription', source: 'reported', checkedAt: NOW, probe: { ok: true }, note: 'reported 4m ago', canRun: ['code'], meters: [{ id: 'five_hour', window: 'PT5H', usedPercent: 23 }] };
  assert.match(renderWatchFrame({ pools: [pool], now: NOW_MS, width: 80 }).join('\n'), /^! Claude plan: reported 4m ago$/m);
  assert.doesNotMatch(renderWatchFrame({ pools: [{ ...pool, source: 'live' }], now: NOW_MS, width: 80 }).join('\n'), /reported/);
});

test('live /usage numbers win, and a CLI that cannot answer is never papered over', async (t) => {
  const { env, save } = setup(t);
  save(payload(raw(99, 2 * HOUR), raw(99, 3 * DAY)));
  const budget = async (deps) => JSON.parse((await runCli(['budget', '--json'], { env, deps })).stdout).pools.find((p) => p.id === 'claude-plan');

  const live = await budget(claudeCli('typical'));
  assert.deepEqual([live.source, live.meters[0].usedPercent, live.note], ['live', 5, undefined]);
  assert.deepEqual((await budget(claudeCli('errorResult'))).probe.ok, false, 'not logged in');
  assert.equal((await budget({})).probe.skipped, 'not installed');
  assert.equal((await budget(claudeCli('unrecognized'))).source, 'reported', 'a format change also falls back');
});

test('without stored limits the probe still says why there are none', async (t) => {
  const { env } = setup(t);
  const { stdout } = await runCli(['budget', '--json'], { env, deps: claudeCli('costSummaryOnly') });
  assert.equal(JSON.parse(stdout).pools.find((p) => p.id === 'claude-plan').probe.error, NO_PLAN_LIMITS);
});

test('--demo and --refresh store nothing', async (t) => {
  const { dir, env } = setup(t);
  await runCli(['statusline', '--demo'], { env, stdin: stdinWith(TYPICAL) });
  await runCli(['statusline', '--refresh'], { env, stdin: stdinWith(TYPICAL) });
  assert.deepEqual(readdirSync(dir), []);
});
