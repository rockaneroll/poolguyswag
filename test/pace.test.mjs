// Pace: how fast a window is being used, and the readings it is worked out from.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { limitsFile, readClaudeLimits, saveClaudeLimits } from '../src/claude-limits.mjs';
import { ConfigError, resolveConfig } from '../src/config.mjs';
import { historyFile, trackPace } from '../src/history.mjs';
import { addSample, describePace, paceOf } from '../src/pace.mjs';
import { buildClaudePools } from '../src/probes/claude.mjs';
import { collectPools } from '../src/probes/index.mjs';
import { plan } from '../src/router.mjs';
import { DAY, HOUR, MIN, NOW, NOW_MS, at, claudePlan, codex, credits, meter, runCli, sealedDeps, tempDir } from './helpers.mjs';

const RESET_IN = 72 * MIN; // the 5h window started 3h48m ago
const five = (used, resetsIn = RESET_IN) => meter('five_hour', 'PT5H', used, resetsIn);
const seen = (agoMs, used, resetsIn = RESET_IN) => ({ at: NOW_MS - agoMs, used, reset: NOW_MS + resetsIn });
const phrase = (m, samples) => describePace({ ...m, pace: paceOf(m, samples, NOW) }, NOW);

test('70% used in minutes and 70% used over hours read differently', () => {
  assert.equal(phrase(five(70), [seen(12 * MIN, 25)]), '5h window: +45% in the last 12m; at this pace it is full in 8m, before it resets in 1h12m');
  assert.equal(phrase(five(70), [seen(50 * MIN, 68)]), '5h window: +2% in the last 50m; at this pace it lasts until it resets');
  assert.equal(phrase(five(70), [seen(50 * MIN, 70)]), '5h window: no change in the last 50m');
});

test('without an earlier reading it is the average since the window started, and says so', () => {
  assert.deepEqual(paceOf(five(70), [], NOW), { basis: 'window', minutes: 228, gained: 70 });
  assert.equal(phrase(five(70), []), '5h window: 70% in the 3h48m since it started; at this pace it lasts until it resets');
  assert.equal(phrase(five(90), []), '5h window: 90% in the 3h48m since it started; at this pace it is full in 25m, before it resets in 1h12m');
});

test('70% used 5 minutes after the window started is told without an earlier reading', () => {
  const pace = paceOf(five(70, 5 * HOUR - 5 * MIN), [], NOW);
  assert.deepEqual([pace.basis, pace.gained, pace.minutes], ['window', 70, 5]);
  assert.equal(Date.parse(pace.fullAt) < NOW_MS + 3 * MIN, true);
});

test('a monthly window starts on the same day of the month before', () => {
  const month = (used, now, reset) => paceOf({ id: 'premium', window: 'P1M', usedPercent: used, resetsAt: reset }, [], now);
  const [dec, feb] = [month(11, '2026-12-05T00:00:00Z', '2027-01-01T00:00:00Z'), month(52, '2027-02-15T00:00:00Z', '2027-03-01T00:00:00Z')];
  assert.deepEqual(dec, { basis: 'window', minutes: 4 * 1440, gained: 11 });
  assert.equal(feb.minutes, 14 * 1440);
  assert.equal(feb.fullAt.slice(0, 10), '2027-02-27');
  assert.equal(month(50, '2027-03-15T00:00:00Z', '2027-03-31T00:00:00Z').minutes, 15 * 1440, 'February has no 31st');
});

test('numbers read a while ago are not called recent', () => {
  const read = NOW_MS - 3 * HOUR;
  const old = (samples) => { const m = five(70); return describePace({ ...m, pace: paceOf(m, samples, read) }, NOW, at(-3 * HOUR)); };
  assert.equal(old([seen(3 * HOUR + 12 * MIN, 25)]), '5h window: +45% in 12m, read 3h ago; at that pace it is full by now, before it resets in 1h12m');
  assert.equal(old([seen(3 * HOUR + 12 * MIN, 70)]), '5h window: no change in 12m, read 3h ago');
  assert.equal(old([]), '5h window: 70% in the first 48m, read 3h ago; at that pace it is full by now, before it resets in 1h12m');
});

test('a big jump counts at once, also in a long window', () => {
  const week = (used) => meter('seven_day', 'P7D', used, 3 * DAY);
  assert.deepEqual([paceOf(week(90), [seen(HOUR, 50, 3 * DAY)], NOW).gained, paceOf(week(90), [seen(HOUR, 50, 3 * DAY)], NOW).minutes], [40, 60]);
  assert.equal(paceOf(week(59), [seen(HOUR, 50, 3 * DAY)], NOW).basis, 'window', 'nine points in an hour of a week are left out');
  assert.equal(paceOf(week(90), [seen(1000, 50, 3 * DAY)], NOW).basis, 'window', 'a second is no span');
});

test('no pace is made up when there is too little to go on', () => {
  assert.equal(paceOf(five(5, 4.6 * HOUR), [], NOW), undefined, 'the window has just started');
  assert.equal(paceOf(five(70, 4.95 * HOUR), [], NOW), undefined, '3 minutes');
  assert.equal(paceOf(five(5, 4.6 * HOUR), [seen(4 * MIN, 1, 4.6 * HOUR)], NOW), undefined, 'readings 4 minutes apart');
  assert.equal(paceOf(five(100), [seen(20 * MIN, 50)], NOW), undefined, 'full already');
  assert.equal(paceOf(five(0), [], NOW), undefined, 'not used');
  for (const m of [{ id: 'balance', remaining: 5 }, { id: 'x', usedPercent: 50 }, { id: 'x', window: 'PT5H', usedPercent: 50 }, five(50, -MIN)]) {
    assert.equal(paceOf(m, [], NOW), undefined);
    assert.deepEqual(addSample([], m, NOW), []);
  }
});

test('readings of another window, of the future or from before a drop are ignored', () => {
  const basis = (samples) => paceOf(five(70), samples, NOW).basis;
  assert.equal(basis([seen(20 * MIN, 60)]), 'recent');
  assert.equal(basis([seen(20 * MIN, 60, RESET_IN + 4 * MIN)]), 'recent', 'reset times move a little');
  assert.equal(basis([seen(20 * MIN, 60, RESET_IN + 6 * MIN)]), 'window', 'another window');
  assert.equal(basis([seen(20 * MIN, 71)]), 'window', 'usage dropped since');
  assert.equal(basis([seen(-20 * MIN, 60)]), 'window', 'read in the future');
  assert.equal(basis([seen(5 * HOUR + MIN, 60)]), 'window', 'read before the window started');
});

test('the comparison goes back a fifth of the window, or to the last reading before that', () => {
  const minutes = (m, samples) => paceOf(m, samples, NOW).minutes;
  assert.equal(minutes(five(70), [seen(3 * HOUR, 10), seen(55 * MIN, 40), seen(10 * MIN, 60)]), 55);
  assert.equal(minutes(five(70), [seen(3 * HOUR, 10), seen(2 * HOUR, 40), seen(MIN, 69)]), 120);
  const week = meter('seven_day', 'P7D', 50, 3 * DAY);
  assert.equal(minutes(week, [seen(40 * HOUR, 10, 3 * DAY), seen(30 * HOUR, 30, 3 * DAY), seen(HOUR, 49, 3 * DAY)]), 30 * 60);
});

test('readings are thinned out and stay few', () => {
  let samples = [];
  for (let i = 0; i <= 1440; i += 1) {
    const now = NOW_MS + i * 10_000; // every 10 seconds for 4 hours
    samples = addSample(samples, { ...five(i / 20), resetsAt: at(5 * HOUR) }, now);
  }
  assert.ok(samples.length >= 10 && samples.length <= 15, `${samples.length} kept`);
  assert.ok(samples.every((s, i) => i === 0 || s.at - samples[i - 1].at >= 5 * MIN));
  assert.equal(addSample(samples, { ...five(1), resetsAt: at(10 * HOUR) }, NOW_MS + 5 * HOUR).length, 1, 'a new window starts afresh');
});

test('plan warns when the chosen pool would soon be full, and still chooses the same pool', () => {
  const config = resolveConfig(undefined);
  const paced = (m, samples) => ({ ...m, pace: paceOf(m, samples, NOW) });
  const decide = (pools) => plan({ task: 'x', pools, config, now: NOW });
  const calm = claudePlan(60);
  const fast = { ...calm, meters: [paced(calm.meters[0], [seen(12 * MIN, 25)]), calm.meters[1]] };
  const decision = decide([fast, codex()]);
  assert.equal(decision.chosen.poolId, decide([calm, codex()]).chosen.poolId);
  assert.deepEqual(decision.warnings, ['Claude plan: 5h window: +35% in the last 12m; at this pace it is full in 13m, before it resets in 1h12m']);

  const week = paced(meter('seven_day', 'P7D', 41, 3 * DAY), [seen(30 * HOUR, 11, 3 * DAY)]);
  assert.ok(week.pace.fullAt, 'full before the reset');
  assert.deepEqual(decide([{ ...calm, meters: [week] }]).warnings, [], 'but days away: nothing to warn about now');
});

test('trackPace stores ids, percentages and times only, in a private file, and uses them next time', (t) => {
  const home = tempDir(t);
  const file = historyFile({ env: {}, home });
  const before = NOW_MS - 12 * MIN;
  const earlier = { ...claudePlan(25), checkedAt: new Date(before).toISOString(), note: 'private note' };
  trackPace(file, [earlier, credits('grant', 50, 5 * DAY)], before);
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(stored, { v: 1, meters: {
    'claude-plan/five_hour': [[before, 25, NOW_MS + RESET_IN]],
    'claude-plan/seven_day': [[before, 41, NOW_MS + 3 * DAY]],
  } });
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  }
  const input = [claudePlan(70)];
  const [now] = trackPace(file, input, NOW);
  assert.deepEqual([now.meters[0].pace.basis, now.meters[0].pace.gained, now.meters[0].pace.minutes], ['recent', 45, 12]);
  assert.equal('pace' in input[0].meters[0], false, 'the input is left alone');

  trackPace(file, [], NOW_MS + 2 * HOUR);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).meters), ['claude-plan/seven_day'], 'readings go when their window resets');
});

test('two sign-in folders never share readings', () => {
  const file = (env) => historyFile({ env, home: '/h' });
  const files = [file({}), file({ CLAUDE_CONFIG_DIR: '/a' }), file({ CODEX_HOME: '/a' }), file({ CLAUDE_CONFIG_DIR: '/b' }), file({ GH_CONFIG_DIR: '/a' }), file({ XDG_CONFIG_HOME: '/a' })];
  assert.equal(new Set(files).size, 6);
  const shared = (home) => historyFile({ env: { XDG_CACHE_HOME: '/cache' }, home });
  assert.notEqual(shared('/a'), shared('/b'), 'two homes with one cache folder');
  const relative = (cwd) => historyFile({ env: { CODEX_HOME: '.codex' }, home: '/h', cwd });
  assert.notEqual(relative('/a'), relative('/b'));
});

test('numbers another program reported are measured from when they were read', (t) => {
  const file = historyFile({ env: {}, home: tempDir(t) });
  const reported = (used, agoMs) => ({ ...claudePlan(used), source: 'reported', checkedAt: at(-agoMs) });
  trackPace(file, [reported(25, 72 * MIN)], NOW_MS - 72 * MIN);
  const { pace } = trackPace(file, [reported(70, HOUR)], NOW)[0].meters[0];
  assert.deepEqual([pace.basis, pace.minutes], ['recent', 12]);
});

test('two reported limits of different age each keep their own time', (t) => {
  const home = tempDir(t);
  const file = limitsFile({ env: {}, home });
  const raw = (used, resetsIn) => ({ used_percentage: used, resets_at: (NOW_MS + resetsIn) / 1000 });
  const save = (agoMs, fiveHour, week) => saveClaudeLimits(file, { rate_limits: { five_hour: raw(fiveHour, HOUR), seven_day: raw(week, 3 * DAY) } }, NOW_MS - agoMs);
  save(198 * MIN, 20, 41);
  save(MIN, 70, 40); // the week went down: its older, higher number is kept
  const limits = readClaudeLimits(file, NOW);
  const pools = buildClaudePools(limits, limits.at, { source: 'reported' });
  const history = historyFile({ env: {}, home });
  const [pool] = trackPace(history, pools, NOW);
  assert.match(describePace(pool.meters[0], NOW, pool.checkedAt), /^5h window: 70% in the 3h59m since it started; at this pace it lasts until it resets$/);
  assert.match(describePace(pool.meters[1], NOW, pool.checkedAt), /^7d window: 41% in the first 3d20h, read 3h18m ago/);
  const stored = JSON.parse(readFileSync(history, 'utf8')).meters;
  assert.deepEqual([stored['claude-plan/five_hour'][0][0], stored['claude-plan/seven_day'][0][0]], [NOW_MS - MIN, NOW_MS - 198 * MIN]);
});

test('a very small gain is not called "no change"', () => {
  const m = meter('premium', 'P1M', 99.9, 12 * DAY);
  const text = phrase(m, [{ at: NOW_MS - DAY, used: 99.86, reset: NOW_MS + 12 * DAY }]);
  assert.match(text, /\+0\.1% in the last 1d; at this pace it is full in 2d/);
  assert.match(phrase(m, [{ at: NOW_MS - DAY, used: 99.9, reset: NOW_MS + 12 * DAY }]), /no change in the last 1d$/);
});

test('after a drop in usage, readings from before it are not compared with', () => {
  // 20%, then 90%, then a larger allowance brings it back to 20%: not "no change".
  assert.match(phrase(five(20), [seen(2 * HOUR, 20), seen(HOUR, 90)]), /^5h window: 20% in the 3h48m since it started/);
  assert.match(phrase(five(30), [seen(2 * HOUR, 20), seen(HOUR, 90), seen(30 * MIN, 25)]), /\+5% in the last 30m/);
  assert.match(phrase(five(95), [seen(50 * MIN, 90), seen(30 * MIN, 25)]), /\+70% in the last 30m/);
  // A jump right after a stored reading is stored too, or the drop would go unseen.
  const jumped = addSample([seen(3 * MIN, 20)], five(90), NOW);
  assert.deepEqual(jumped.map((s) => s.used), [20, 90]);
  assert.deepEqual(addSample(jumped, five(20), NOW_MS + 10 * MIN).map((s) => s.used), [20]);
});

test('the newest reading is always kept, so a small rise before a drop is seen', () => {
  let samples = [];
  const read = (minutes, used) => { samples = addSample(samples, five(used), NOW_MS + minutes * MIN); return samples.map((s) => s.used); };
  assert.deepEqual([read(0, 20), read(3, 29), read(4, 29.5)], [[20], [20, 29], [20, 29.5]]);
  assert.deepEqual(read(7, 20), [20], 'dropped: start again');
  assert.deepEqual([read(7.5, 104), read(7.6, 20)], [[20, 100], [20]], 'more than 100 is stored as 100, which can be read back');
  for (let minute = 8; minute < 70; minute += 1) read(minute, 20);
  assert.ok(samples.length < 16, `${samples.length} readings after an hour of one per minute`);
});

test('declared, demo and failed pools are never recorded', (t) => {
  const file = historyFile({ env: {}, home: tempDir(t) });
  const pools = [{ ...claudePlan(), source: 'config' }, { ...codex(), source: 'demo' }, { ...codex(), id: 'broken', probe: { ok: false, error: 'x' } }];
  assert.deepEqual(trackPace(file, pools, NOW), pools);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).meters, {});
});

test('a damaged file or an unusable cache folder never breaks the numbers', (t) => {
  const home = tempDir(t);
  const file = historyFile({ env: {}, home });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  for (const text of ['', '{', 'null', '[]', '{"v":2}', '{"v":1,"meters":null}', '{"v":1,"meters":{"claude-plan/five_hour":7}}', '{"v":1,"meters":{"claude-plan/five_hour":[1,null,["a",2,3],[1]]}}']) {
    writeFileSync(file, text);
    assert.equal(trackPace(file, [claudePlan(70)], NOW)[0].meters[0].pace.basis, 'window', text);
  }
  const row = (sample) => JSON.stringify({ v: 1, meters: { 'claude-plan/five_hour': [sample] } });
  const [before, reset] = [NOW_MS - 20 * MIN, NOW_MS + RESET_IN];
  for (const [sample, basis] of [[[before, 60, reset], 'recent'], [[before, -1e9, reset], 'window'], [[before, 101, reset], 'window']]) {
    writeFileSync(file, row(sample));
    assert.equal(trackPace(file, [claudePlan(70)], NOW)[0].meters[0].pace.basis, basis, JSON.stringify(sample));
  }
  writeFileSync(file, JSON.stringify({ v: 1, meters: { 'other/x': [[before, 5, 9e15]] } }));
  trackPace(file, [claudePlan(70)], NOW);
  assert.ok(!readFileSync(file, 'utf8').includes('other/x'), 'a reset years away is not a quota window');
  const foreign = { ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}/x`, [[before, 5, reset]]])), 'any text at all': [[before, 5, reset]], 'later/x': [[NOW_MS + 9e14, 1, NOW_MS + 9e14 + 1e9]] };
  writeFileSync(file, JSON.stringify({ v: 1, meters: foreign }));
  trackPace(file, [claudePlan(70)], NOW);
  const kept = Object.keys(JSON.parse(readFileSync(file, 'utf8')).meters);
  assert.ok(kept.length < 60 && kept.includes('claude-plan/five_hour') && !kept.includes('any text at all') && !kept.includes('later/x'), kept.join());
  trackPace(file, [{ ...claudePlan(70), checkedAt: at(6 * MIN) }], NOW_MS + 6 * MIN);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).meters['claude-plan/five_hour'].length, 2, 'our own readings survive the limit');
  writeFileSync(file, row([before, 60, reset]) + ' '.repeat(300_000));
  assert.equal(trackPace(file, [claudePlan(70)], NOW)[0].meters[0].pace.basis, 'window', 'too large to be ours');
  assert.ok(statSync(file).size < 1000);
  const blocked = join(tempDir(t), 'file');
  writeFileSync(blocked, '');
  const [pool] = trackPace(historyFile({ env: { XDG_CACHE_HOME: blocked }, home }), [claudePlan(70)], NOW);
  assert.equal(pool.meters[0].pace.basis, 'window');
});

test('collectPools tracks live pools; not in demo, and not with history: false', async () => {
  let calls = 0;
  const deps = sealedDeps({ trackPace: (pools) => { calls += 1; return pools; } });
  await collectPools({ config: resolveConfig(undefined), deps });
  assert.equal(calls, 1);
  await collectPools({ config: resolveConfig({ history: false }), deps });
  await collectPools({ demo: true, deps });
  assert.equal(calls, 1);
  assert.throws(() => resolveConfig({ history: 'no' }), ConfigError);
});

/** The CLI with a Claude plan at a given percentage, `ago` before NOW. */
async function cli(argv, { home, used, ago = 0 }) {
  const now = new Date(NOW_MS - ago);
  const trackWith = (pools, when) => trackPace(historyFile({ env: {}, home }), pools.map((p) => (p.id === 'claude-plan' ? { ...claudePlan(used), checkedAt: now.toISOString() } : p)), when);
  return runCli(argv, { home, cwd: home, now, deps: { trackPace: trackWith } });
}

test('budget shows the pace, plan warns, --json carries it, --acp does not', async (t) => {
  const home = tempDir(t);
  await cli(['budget'], { home, used: 25, ago: 12 * MIN });
  const text = (await cli(['budget'], { home, used: 60 })).stdout;
  assert.match(text, /\nPACE\nClaude plan, 5h window: \+35% in the last 12m; at this pace it is full in 13m,\n {2}before it resets in 1h12m\nClaude plan, 7d window: 41% in the 4d since it started/);
  assert.ok(text.split('\n').every((line) => line.length <= 80));
  const json = JSON.parse((await cli(['budget', '--json'], { home, used: 60 })).stdout);
  assert.equal(json.pools.find((p) => p.id === 'claude-plan').meters[0].pace.gained, 35);
  assert.doesNotMatch((await cli(['budget', '--acp'], { home, used: 60 })).stdout, /pace/i);
  assert.match((await cli(['plan', 'x'], { home, used: 60 })).stdout, /! Claude plan: 5h window: \+35% in the last 12m/);
  const demo = await runCli(['budget', '--demo'], { home });
  assert.doesNotMatch(demo.stdout, /PACE/);
});

test('the CLI keeps readings under the home it is given, and none with history: false or --demo', async (t) => {
  for (const [argv, config, expected] of [[['budget'], {}, true], [['budget'], { history: false }, false], [['budget', '--demo'], {}, false]]) {
    const home = tempDir(t);
    writeFileSync(join(home, 'c.json'), JSON.stringify(config));
    await runCli([...argv, '--config', join(home, 'c.json')], { home, cwd: home, deps: { trackPace: undefined } });
    const dir = join(home, '.cache', 'poolguyswag');
    assert.equal(existsSync(dir) && readdirSync(dir).some((name) => name.startsWith('history-')), expected, JSON.stringify([argv, config]));
  }
});
