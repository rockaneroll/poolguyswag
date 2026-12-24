// Claude Code probe: the /usage prose parser and the (fake) process around it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveStatus } from '../src/model.mjs';
import { CLAUDE_USAGE_ARGS, NO_PLAN_LIMITS, UNRECOGNIZED_USAGE, parseClaudeUsage, probeClaude } from '../src/probes/claude.mjs';
import { renderBudget } from '../src/render.mjs';
import { fakeKey, fixture, sealedDeps, spawnPrinting } from './helpers.mjs';

const usage = fixture('claude-usage');
const parse = (name) => parseClaudeUsage(usage[name].stdout.result, usage[name].now);
const installed = { which: (name) => `/opt/fake/bin/${name}` };
const probe = (spawn, env = {}, timeoutMs) => probeClaude({ deps: sealedDeps({ ...installed, spawn, env }), timeoutMs });

test('typical output: plan pool with 5h and weekly meters, plus one pool per model', () => {
  const [plan, fable, ...rest] = parse('typical');
  assert.equal(rest.length, 0);
  assert.deepEqual(
    { id: plan.id, provider: plan.provider, kind: plan.kind, source: plan.source, probe: plan.probe },
    { id: 'claude-plan', provider: 'claude', kind: 'subscription', source: 'live', probe: { ok: true } },
  );
  assert.deepEqual(plan.meters, [
    { id: 'five_hour', label: '5-hour limit', window: 'PT5H', usedPercent: 5, resetsAt: '2026-12-13T20:00:00.000Z' },
    { id: 'seven_day', label: 'Weekly limit', window: 'P7D', usedPercent: 36, resetsAt: '2026-12-14T12:00:00.000Z' },
  ]);
  assert.deepEqual(plan.canRun, ['code', 'review', 'research', 'bulk']);

  assert.equal(fable.id, 'claude-fable-weekly');
  assert.equal(fable.label, 'Fable weekly');
  assert.deepEqual(fable.meters, [{ id: 'seven_day', label: 'Weekly limit', window: 'P7D', usedPercent: 90, resetsAt: '2026-12-14T11:59:00.000Z' }]);
  assert.deepEqual(fable.canRun, [], 'a per-model cap is informational, never a routing target');
});

test('a progress segment between "% used" and "resets" is accepted and ignored', async () => {
  const { now, stdout } = usage.progressSegment;
  const [plan, fable, ...rest] = parse('progressSegment');
  assert.equal(rest.length, 0);
  assert.deepEqual(plan.probe, { ok: true });
  assert.deepEqual(plan.meters, [
    { id: 'five_hour', label: '5-hour limit', window: 'PT5H', usedPercent: 100, resetsAt: '2026-12-13T10:50:00.000Z' },
    { id: 'seven_day', label: 'Weekly limit', window: 'P7D', usedPercent: 70, resetsAt: '2026-12-14T12:00:00.000Z' },
  ]);
  assert.equal(fable.id, 'claude-fable-weekly');
  assert.deepEqual(fable.meters, [{ id: 'seven_day', label: 'Weekly limit', window: 'P7D', usedPercent: 100, resetsAt: '2026-12-14T12:00:00.000Z' }]);
  assert.equal(deriveStatus(plan, { now }), 'EXHAUSTED');

  const text = renderBudget([plan, fable], { now });
  assert.doesNotMatch(text, /no usage data/);
  assert.match(text, /Claude plan\s+5h\s.*\s100%\s+0%\s+in 35m\s/);

  const live = await probe(spawnPrinting({ stdout: JSON.stringify(stdout) }));
  assert.deepEqual(live.map((p) => [p.id, p.probe.ok, p.meters.map((m) => m.usedPercent)]), [['claude-plan', true, [100, 70]], ['claude-fable-weekly', true, [100]]]);
});

test('old formats still parse, and parse exactly the same with a progress segment added', () => {
  for (const name of ['typical', 'sessionNotStarted', 'bulletsAndDecimals', 'yearRollover', 'unparseableReset']) {
    const { stdout, now } = usage[name];
    const plain = parse(name);
    assert.equal(plain[0].probe.ok, true, name);
    const withProgress = stdout.result.replace(/% used( [·•] )/g, (_, bullet) => `% used${bullet}2h 10m of 5h${bullet}`);
    assert.notEqual(withProgress, stdout.result, name);
    assert.deepEqual(parseClaudeUsage(withProgress, now), plain, name);
  }
});

test('the progress text itself is never read: no reset time is derived from it', () => {
  const text = 'Current session: 40% used · 2h 10m of 5h\nCurrent week (all models): 10% used · day 2 of 7 · resets soon';
  const [plan, ...rest] = parseClaudeUsage(text, usage.typical.now);
  assert.equal(rest.length, 0);
  assert.deepEqual(plan.meters, [
    { id: 'five_hour', label: '5-hour limit', window: 'PT5H', usedPercent: 40 },
    { id: 'seven_day', label: 'Weekly limit', window: 'P7D', usedPercent: 10, resetsRaw: 'soon' },
  ]);
});

test('reset prose resolves to RFC 3339 in the printed IANA zone', () => {
  for (const [name, { expectResetsAt }] of Object.entries(usage)) {
    if (!expectResetsAt) continue;
    const pools = parse(name);
    for (const [path, expected] of Object.entries(expectResetsAt)) {
      const [poolId, meterId] = path.split('/');
      const found = pools.find((p) => p.id === poolId)?.meters.find((m) => m.id === meterId);
      assert.equal(found?.resetsAt, expected, `${name}: ${path}`);
    }
  }
});

test('a 0% session with no reset time is a window that has not started', () => {
  const [plan] = parse('sessionNotStarted');
  assert.deepEqual(plan.meters[0], { id: 'five_hour', label: '5-hour limit', window: 'PT5H', usedPercent: 0 });
  assert.equal(plan.meters[1].usedPercent, 36);
  assert.equal(deriveStatus(plan, { now: usage.sessionNotStarted.now }), 'CALM');
  assert.match(renderBudget([plan], { now: usage.sessionNotStarted.now }), /0%\s+100%\s+not started/);
});

test('other bullets, decimals and indentation are understood', () => {
  const [plan] = parse('bulletsAndDecimals');
  assert.deepEqual(plan.meters.map((m) => m.usedPercent), [12.5, 99.9]);
  assert.equal(deriveStatus(plan, { now: usage.bulletsAndDecimals.now }), 'TIGHT', '99.9% is not exhausted');
});

test('a 100% session is EXHAUSTED', () => {
  const [plan] = parse('yearRollover');
  assert.equal(deriveStatus(plan, { now: usage.yearRollover.now }), 'EXHAUSTED');
});

test('reset prose we cannot resolve is kept raw, never guessed', () => {
  const [plan] = parse('unparseableReset');
  const [session, week] = plan.meters;
  assert.equal(session.resetsRaw, 'soon');
  assert.equal(week.resetsRaw, 'Dec 20, 9am (Mars/Olympus_Mons)');
  assert.equal('resetsAt' in session || 'resetsAt' in week, false);
});

test('unrecognized text fails the probe instead of inventing numbers', () => {
  const noPercent = 'Current session: lots used · 4h 25m of 5h · resets 3pm (America/New_York)';
  for (const text of [usage.unrecognized.stdout.result, '', 'Current session: lots used', noPercent, undefined]) {
    const pools = parseClaudeUsage(text, usage.unrecognized.now);
    assert.equal(pools.length, 1);
    assert.deepEqual(pools[0].probe, { ok: false, error: UNRECOGNIZED_USAGE });
    assert.equal(UNRECOGNIZED_USAGE, 'unrecognized /usage output');
    assert.deepEqual(pools[0].meters, []);
    assert.equal(deriveStatus(pools[0]), 'UNKNOWN');
  }
});

test('a cost summary without plan windows says so and names a next step', async () => {
  const { stdout, now } = usage.costSummaryOnly;
  const pools = await probe(spawnPrinting({ stdout: JSON.stringify(stdout) }));
  assert.equal(pools.length, 1);
  const [plan] = pools;
  assert.deepEqual(plan.probe, { ok: false, error: NO_PLAN_LIMITS });
  assert.notEqual(NO_PLAN_LIMITS, UNRECOGNIZED_USAGE);
  assert.match(NO_PLAN_LIMITS, /no plan limits/);
  assert.match(NO_PLAN_LIMITS, /claude auth status/);
  assert.deepEqual(plan.meters, [], 'a $0 session cost is never read as quota');
  assert.equal(deriveStatus(plan, { now }), 'UNKNOWN');
  assert.match(renderBudget(pools, { now }).replace(/\s+/g, ' '), /no plan limits.*claude auth status/);

  const both = `${stdout.result}\n${usage.typical.stdout.result}`;
  assert.deepEqual(parseClaudeUsage(both, usage.typical.now), parse('typical'), 'windows win over the summary');

  for (const drifted of ['Current session: 5 percent consumed', 'Current week (all models): loading']) {
    const [pool] = parseClaudeUsage(`${stdout.result}\n${drifted}`, now);
    assert.deepEqual(pool.probe, { ok: false, error: UNRECOGNIZED_USAGE }, 'a window line we cannot read is a format change');
  }
});

test('probe runs the zero-token /usage command without ANTHROPIC_API_KEY', async () => {
  const spawn = spawnPrinting({ stdout: JSON.stringify(usage.typical.stdout) });
  const pools = await probe(spawn, { ANTHROPIC_API_KEY: fakeKey(), KEEP_ME: 'yes' });
  assert.deepEqual(pools.map((p) => p.id), ['claude-plan', 'claude-fable-weekly']);
  assert.equal(spawn.calls.length, 1);
  const [{ command, args, options }] = spawn.calls;
  assert.equal(command, 'claude');
  assert.deepEqual(args, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence']);
  assert.deepEqual(args, [...CLAUDE_USAGE_ARGS]);
  assert.equal('ANTHROPIC_API_KEY' in options.env, false, 'with the key set, claude would bill the API');
  assert.equal(options.env.KEEP_ME, 'yes');
});

test('a missing CLI is "not installed": no spawn, not an error', async () => {
  const [plan] = await probeClaude({ deps: sealedDeps() });
  assert.deepEqual(plan.probe, { ok: false, skipped: 'not installed' });
  assert.equal(plan.id, 'claude-plan');
});

test('failures become a failed pool with a short sanitized error', async () => {
  const key = fakeKey();
  const cases = [
    [{ stdout: JSON.stringify(usage.errorResult.stdout) }, /claude reported an error: Not logged in/],
    [{ stdout: JSON.stringify(usage.unrecognized.stdout) }, /^unrecognized \/usage output$/],
    [{ stdout: 'not json at all' }, /did not return JSON/],
    [{ code: 1, stderr: `boom\nauth failed for key ${key}` }, /claude exited with code 1: auth failed for key <redacted>/],
    [{ error: Object.assign(new Error('spawn claude EACCES'), { code: 'EACCES' }) }, /EACCES/],
  ];
  for (const [behavior, expected] of cases) {
    const [plan, ...rest] = await probe(spawnPrinting(behavior), { ANTHROPIC_API_KEY: key });
    assert.equal(rest.length, 0);
    assert.equal(plan.probe.ok, false);
    assert.match(plan.probe.error, expected);
    assert.equal(plan.probe.error.includes(key), false);
  }
});

test('a hung CLI is killed hard at the timeout', async () => {
  const spawn = spawnPrinting({ hang: true });
  const [plan] = await probe(spawn, {}, 25);
  assert.match(plan.probe.error, /claude timed out after/);
  assert.deepEqual(spawn.calls[0].child.signals, ['SIGKILL']);
});
