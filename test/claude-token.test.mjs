// A token in the environment or in Claude Code's settings takes claude off the plan: found, said, and read around.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { offPlanText, readClaudeToken } from '../src/claude-token.mjs';
import { CLAUDE_USAGE_ARGS, NO_OWN_SIGN_IN, NO_PLAN_LIMITS, OWN_SIGN_IN_ARGS, probeClaude } from '../src/probes/claude.mjs';
import { plan } from '../src/router.mjs';
import { renderWatchFrame } from '../src/watch.mjs';
import { NOW_MS, NOWHERE, fakeKey, fixture, runCli, sealedDeps, spawnPrinting, tempDir } from './helpers.mjs';

const usage = fixture('claude-usage');
// Assembled, so that the repo holds nothing that looks like an address of a person.
const GATEWAY = ['http://user:hunter2', 'gateway.test:8080/v1?k=private'].join('@');
const USER_FILE = '~/.claude/settings.json';

function folders(t) {
  const dir = tempDir(t);
  const home = join(dir, 'home');
  const cwd = join(dir, 'work');
  const put = (root, name, env) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof env === 'string' ? env : JSON.stringify({ env }));
  };
  const read = (env = {}) => readClaudeToken({ env, cwd, home });
  return { home, cwd, put, read };
}

test('no token: claude uses its own sign-in, whatever the address is', (t) => {
  const { home, put, read } = folders(t);
  assert.equal(read(), null);
  assert.equal(read({ ANTHROPIC_BASE_URL: GATEWAY, ANTHROPIC_API_KEY: fakeKey() }), null);
  for (const text of ['not json', 'null', '[]', '{"env":null}', '{"env":"x"}', '{"env":{"ANTHROPIC_AUTH_TOKEN":5}}']) {
    put(home, '.claude/settings.json', text);
    assert.equal(read(), null, text);
  }
});

test('the nearest settings file wins over the others and over the environment', (t) => {
  const { home, cwd, put, read } = folders(t);
  const env = { ANTHROPIC_AUTH_TOKEN: fakeKey('env'), ANTHROPIC_BASE_URL: 'https://env.test' };
  assert.deepEqual(read(env), { from: 'your environment', host: 'env.test' });
  put(home, '.claude/settings.json', { ANTHROPIC_AUTH_TOKEN: fakeKey('user'), ANTHROPIC_BASE_URL: GATEWAY });
  assert.deepEqual(read(env), { from: USER_FILE, host: 'gateway.test:8080' });
  put(cwd, '.claude/settings.json', { ANTHROPIC_AUTH_TOKEN: fakeKey('project') });
  assert.deepEqual(read(env), { from: '.claude/settings.json', host: 'gateway.test:8080' }, 'each variable is looked up on its own');
  put(cwd, '.claude/settings.local.json', { ANTHROPIC_AUTH_TOKEN: '' });
  assert.equal(read(env), null, 'an empty value turns the token off');
});

test('CLAUDE_CONFIG_DIR replaces the home folder, and its path is not shown', (t) => {
  const { home, cwd, put, read } = folders(t);
  put(home, '.claude/settings.json', { ANTHROPIC_AUTH_TOKEN: fakeKey() });
  assert.equal(read({ CLAUDE_CONFIG_DIR: cwd }), null);
  put(cwd, 'settings.json', { ANTHROPIC_AUTH_TOKEN: fakeKey(), ANTHROPIC_BASE_URL: 'nonsense' });
  assert.deepEqual(read({ CLAUDE_CONFIG_DIR: cwd }), { from: '$CLAUDE_CONFIG_DIR/settings.json' });
});

const probe = (stdout, overrides) => {
  const spawn = spawnPrinting({ stdout: JSON.stringify(stdout) });
  const deps = sealedDeps({ which: () => '/opt/fake/bin/claude', spawn, ...overrides });
  return probeClaude({ deps }).then((pools) => ({ pools, call: spawn.calls[0] }));
};
const limits = usage.typical.stdout;
const costOnly = usage.costSummaryOnly.stdout;
const TOKEN = { from: USER_FILE, host: 'gateway.test:8080' };

test('with a token the limits are asked for with your own sign-in, and the plan is marked', async () => {
  const env = { PATH: '/opt/fake/bin', ANTHROPIC_AUTH_TOKEN: fakeKey(), ANTHROPIC_BASE_URL: GATEWAY };
  const { pools, call } = await probe(limits, { env, claudeToken: () => TOKEN });
  assert.deepEqual(call.args, [...OWN_SIGN_IN_ARGS, ...CLAUDE_USAGE_ARGS]);
  assert.deepEqual(call.options.env, { PATH: '/opt/fake/bin' });
  assert.equal(env.ANTHROPIC_BASE_URL, GATEWAY, "the caller's environment is left alone");
  assert.equal(pools[0].probe.ok, true);
  assert.ok(pools[0].meters.length > 0);
  assert.equal(pools[0].offPlan, offPlanText(TOKEN));

  const own = await probe(limits, { env: { ANTHROPIC_BASE_URL: GATEWAY }, claudeToken: () => null });
  assert.deepEqual(own.call.args, [...CLAUDE_USAGE_ARGS], 'nothing changes without a token');
  assert.deepEqual(own.call.options.env, { ANTHROPIC_BASE_URL: GATEWAY });
  assert.equal(own.pools[0].offPlan, undefined);
});

test('no plan limits: the reason says how to sign in next to the token', async () => {
  const withToken = await probe(costOnly, { claudeToken: () => TOKEN });
  assert.equal(withToken.pools[0].probe.error, NO_OWN_SIGN_IN);
  assert.equal(withToken.pools[0].offPlan, offPlanText(TOKEN));
  const without = await probe(costOnly, { claudeToken: () => null });
  assert.equal(without.pools[0].probe.error, NO_PLAN_LIMITS);
  const missing = await probe(costOnly, { which: () => null, claudeToken: () => TOKEN });
  assert.equal(missing.pools[0].offPlan, undefined, 'not installed: nothing would run');
});

test('plan uses a marked Claude plan last, and an explicit --pool still wins with a warning', async () => {
  const { pools: [claude] } = await probe(limits, { claudeToken: () => TOKEN });
  const meter = { id: 'primary', window: 'P7D', usedPercent: 90 };
  const codex = { ...claude, id: 'codex', label: 'Codex', provider: 'codex', meters: [meter], offPlan: undefined, note: undefined };
  const decide = (extra) => plan({ task: 'x', pools: [claude, codex], config: { routes: { code: ['claude-plan', 'codex'] } }, now: NOW_MS, ...extra });
  const routed = decide();
  assert.equal(routed.chosen.poolId, 'codex');
  assert.equal(routed.fallbackChain[0].why, `last resort — ${claude.offPlan}`);
  const named = decide({ pool: 'claude-plan' });
  assert.equal(named.chosen.poolId, 'claude-plan');
  assert.ok(named.warnings.includes(`--pool claude-plan honored anyway — ${claude.offPlan}`));
  assert.match(renderWatchFrame({ pools: [claude], now: NOW_MS, width: 80 }).join(' ').replace(/\s+/g, ' '), /! \S.*claude runs on ANTHROPIC_AUTH_TOKEN/);
  const alone = decide({ pools: [claude] });
  assert.ok(alone.warnings.includes(`${claude.label}: ${claude.offPlan}`), 'the numbers are known, so nothing runs blind');
});

test('budget, its JSON and the plan name the file and the host, never the token or the address', async (t) => {
  const { home, cwd, put } = folders(t);
  const token = fakeKey('secret');
  put(home, '.claude/settings.json', { ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_BASE_URL: GATEWAY });
  for (const argv of [['budget'], ['budget', '--json'], ['budget', '--acp'], ['plan', 'x']]) {
    const deps = sealedDeps({ which: (bin) => (bin === 'claude' ? '/opt/fake/bin/claude' : null), spawn: spawnPrinting({ stdout: JSON.stringify(limits) }) });
    const { stdout, stderr } = await runCli(argv, { home, cwd, deps, env: { XDG_CACHE_HOME: NOWHERE } });
    const text = `${stdout}${stderr}`;
    assert.match(text.replace(/\s+/g, ' '), /ANTHROPIC_AUTH_TOKEN from ~\/\.claude\/settings\.json and sends tasks to gateway\.test:8080/, argv.join(' '));
    for (const hidden of [token, 'hunter2', 'private']) assert.ok(!text.includes(hidden), `${argv.join(' ')} shows ${hidden}`);
  }
});
