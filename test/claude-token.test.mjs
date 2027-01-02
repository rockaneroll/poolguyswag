// A token in the environment or in Claude Code's settings takes claude off the plan: found, said, and read around.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { toAcp } from '../src/acp.mjs';
import { offPlanText, readClaudeToken } from '../src/claude-token.mjs';
import { prepareEnv } from '../src/exec.mjs';
import { callMcpTool } from '../src/mcp-tools.mjs';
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

test('a settings file that is no regular file is skipped instead of waited for', { skip: process.platform === 'win32' && 'needs mkfifo' }, (t) => {
  const { home, cwd } = folders(t);
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  execFileSync('mkfifo', [join(cwd, '.claude', 'settings.json')]);
  // In a process of its own: reading a pipe nobody writes to would block this one for good.
  const code = `import { readClaudeToken } from ${JSON.stringify(new URL('../src/claude-token.mjs', import.meta.url).href)};
    console.log(JSON.stringify(readClaudeToken(${JSON.stringify({ env: {}, cwd, home })})));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  assert.equal(child.stdout.trim(), 'null', child.signal ?? child.stderr);
});

test('a settings file that starts with a byte order mark is read', (t) => {
  const { home, put, read } = folders(t);
  put(home, '.claude/settings.json', `\uFEFF${JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: fakeKey() } })}`);
  assert.deepEqual(read(), { from: USER_FILE });
});

test('a settings file far larger than a real one is skipped', (t) => {
  const { home, put, read } = folders(t);
  const env = { ANTHROPIC_AUTH_TOKEN: fakeKey() };
  put(home, '.claude/settings.json', JSON.stringify({ env, filler: 'x'.repeat(1024 * 1024) }));
  assert.equal(read(), null);
  put(home, '.claude/settings.json', env);
  assert.deepEqual(read(), { from: USER_FILE });
});

test('only the host of a web address of normal length is named', (t) => {
  const { read } = folders(t);
  const hostFor = (address) => read({ ANTHROPIC_AUTH_TOKEN: fakeKey(), ANTHROPIC_BASE_URL: address }).host;
  assert.equal(hostFor('https://gateway.test/v1'), 'gateway.test');
  assert.equal(hostFor(`https://${'a'.repeat(300)}.test`), undefined);
  assert.equal(hostFor('note://Any-Text.goes.here'), undefined);
});

test('ACP and pgs_pools also say it when the probe failed or the status line gave the limits', async () => {
  const reported = { at: NOW_MS, session: { usedPercent: 12, resetsAt: '2026-12-13T18:00:00Z' } };
  const failed = await probe(costOnly, { claudeToken: () => TOKEN });
  const fallback = await probe(costOnly, { claudeToken: () => TOKEN, claudeLimits: () => reported });
  assert.equal(failed.pools[0].probe.ok, false);
  assert.equal(fallback.pools[0].source, 'reported');
  assert.equal(fallback.pools[0].meters[0].usedPercent, 12);
  for (const { pools } of [failed, fallback]) {
    const [{ description }] = toAcp(pools, { now: NOW_MS }).pools;
    assert.ok(description.endsWith(`; ${offPlanText(TOKEN)}`), description);
    const answer = await callMcpTool('pgs_pools', {}, { config: {}, now: NOW_MS, redactOpts: { home: '' }, read: async () => ({ pools, checkedAt: NOW_MS }) });
    assert.equal(JSON.parse(answer.content[0].text).pools[0].offPlan, offPlanText(TOKEN));
  }
  const fine = await probe(limits, { claudeToken: () => TOKEN });
  assert.equal(toAcp(fine.pools, { now: NOW_MS }).pools[0].description, offPlanText(TOKEN), 'said once');
});

test('exec does not claim the plan is billed while a token is set', async () => {
  const { pools: [pool] } = await probe(limits, { claudeToken: () => TOKEN });
  const env = { ANTHROPIC_API_KEY: fakeKey() };
  const marked = prepareEnv(pool, ['claude', '-p', 'x'], env);
  assert.deepEqual(marked.notes, ['ANTHROPIC_API_KEY is removed from the child environment']);
  assert.deepEqual(marked.env, {});
  assert.match(prepareEnv({ ...pool, offPlan: undefined }, ['claude', '-p', 'x'], env).notes[0], /bills the subscription/);
});
