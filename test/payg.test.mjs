// The pay-as-you-go lock: spending beyond a plan needs an explicit yes.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { ConfigError, DEFAULT_CONFIG, resolveConfig } from '../src/config.mjs';
import { MCP_PROTOCOL_VERSION, runMcpServer } from '../src/mcp.mjs';
import { renderBudget } from '../src/render.mjs';
import { RouterError, plan } from '../src/router.mjs';
import { SETUP_ADVICE, SETUP_LINES } from '../src/setup.mjs';
import { renderWatchFrame } from '../src/watch.mjs';
import { DAY, NOW, at, claudePlan, codex, credits, deepseek, fakeFetch, pool, resetCredits, runCli, sealedDeps, spawnPrinting, tempDir } from './helpers.mjs';

const config = resolveConfig(undefined);
const decide = (pools, input = {}) => plan({ task: 'tidy the changelog', pools, config, now: NOW, timeZone: 'UTC', ...input });
const chain = (decision) => [decision.chosen?.poolId, ...decision.fallbackChain.map((f) => f.poolId)];
const skippedWhy = (decision, id) => decision.skipped.find((s) => s.poolId === id)?.why;
const LOCKED = 'pay as you go — never used unless --allow-payg';
const everyPool = () => [claudePlan(), codex(), deepseek(), credits('soon', 50, 5 * DAY)];

test('a pay-as-you-go pool is locked on every route by default', () => {
  assert.equal(DEFAULT_CONFIG.allowPayg, false);
  for (const type of ['code', 'review', 'research', 'bulk']) {
    const decision = decide(everyPool(), { type });
    assert.equal(chain(decision).includes('deepseek'), false, type);
    assert.equal(skippedWhy(decision, 'deepseek'), LOCKED, type);
  }
  assert.deepEqual(chain(decide(everyPool(), { type: 'bulk' })), ['soon', 'codex', 'claude-plan']);
});

test('the kind decides, not the name: a manual payg pool is locked, prepaid credits are not', () => {
  const metered = pool('team-api', { label: 'Team API', kind: 'payg', meters: [{ id: 'balance', remaining: 90, unit: 'USD' }] });
  const decision = decide([metered, credits('prepaid', 50, 30 * DAY)]);
  assert.deepEqual(chain(decision), ['prepaid']);
  assert.equal(skippedWhy(decision, 'team-api'), LOCKED);
});

test('the flag or the config releases the lock, and the route order applies again', () => {
  for (const input of [{ allowPayg: true }, { config: { ...config, allowPayg: true } }]) {
    assert.deepEqual(chain(decide(everyPool(), input)), ['soon', 'claude-plan', 'codex', 'deepseek']);
    assert.deepEqual(chain(decide(everyPool(), { ...input, type: 'bulk' })), ['deepseek', 'soon', 'codex', 'claude-plan']);
  }
  for (const value of ['true', 1, null]) assert.equal(skippedWhy(decide(everyPool(), { allowPayg: value }), 'deepseek'), LOCKED);
});

test('the two locks are separate', () => {
  const dry = [claudePlan(100), codex(100), deepseek(), resetCredits()];
  const reserveOnly = decide(dry, { allowReserve: true });
  assert.deepEqual(chain(reserveOnly), ['codex-reset-credits']);
  assert.equal(skippedWhy(reserveOnly, 'deepseek'), LOCKED);
  const paygOnly = decide(dry, { allowPayg: true });
  assert.deepEqual(chain(paygOnly), ['deepseek']);
  assert.match(skippedWhy(paygOnly, 'codex-reset-credits'), /--allow-reserve$/);
});

test('with every plan full, the advice is to wait and names the locked pool', () => {
  const decision = decide([claudePlan(100), codex(100), deepseek()]);
  assert.equal(decision.chosen, null);
  assert.match(decision.recommendation, /^wait until /);
  assert.match(decision.recommendation, /; pay-as-you-go option: --allow-payg \(DeepSeek: CN¥150\.00 left\)/);
});

test('a locked pool that could not take the task is not offered', () => {
  const failed = pool('deepseek', { label: 'DeepSeek', kind: 'payg', probe: { ok: false, error: 'timed out' } });
  const unset = pool('deepseek', { label: 'DeepSeek', kind: 'payg', probe: { ok: false, skipped: 'not configured' } });
  const spent = { ...deepseek(), state: 'exhausted' }; // the provider says so, whatever the balance
  const silent = pool('deepseek', { label: 'DeepSeek', kind: 'payg' }); // no figures at all
  for (const spare of [deepseek(0), deepseek(1.5), failed, unset, spent, silent]) {
    const decision = decide([claudePlan(100), spare]);
    assert.equal(decision.chosen, null, 'a failed probe is no way around the lock either');
    assert.doesNotMatch(decision.recommendation, /--allow-payg/);
  }
  assert.equal(skippedWhy(decide([claudePlan(), unset]), 'deepseek'), 'not configured');
  assert.equal(skippedWhy(decide([codex(), deepseek()], { type: 'image' }), 'deepseek'), 'cannot run image tasks');
});

test('--pool alone does not release the lock', () => {
  assert.throws(() => decide(everyPool(), { pool: 'deepseek' }), (error) =>
    error instanceof RouterError && error.code === 'PAYG_NOT_ALLOWED' && /--allow-payg/.test(error.message));
  assert.equal(decide(everyPool(), { pool: 'deepseek', allowPayg: true }).chosen.poolId, 'deepseek');
});

test('config: allowPayg is a boolean', () => {
  assert.equal(resolveConfig({ allowPayg: true }).allowPayg, true);
  assert.throws(() => resolveConfig({ allowPayg: 'yes' }), (error) =>
    error instanceof ConfigError && /allowPayg: expected true or false, got a string/.test(error.message));
});

test('cli: plan keeps the demo balance locked until --allow-payg', async () => {
  const locked = JSON.parse((await runCli(['plan', 'x', '--type', 'bulk', '--demo', '--json'])).stdout);
  assert.equal(locked.chosen.poolId, 'claude-api');
  assert.equal(locked.skipped.find((s) => s.poolId === 'deepseek').why, LOCKED);
  const open = JSON.parse((await runCli(['plan', 'x', '--type', 'bulk', '--demo', '--json', '--allow-payg'])).stdout);
  assert.equal(open.chosen.poolId, 'deepseek');

  const named = await runCli(['plan', 'x', '--demo', '--pool', 'deepseek']);
  assert.equal(named.code, 2);
  assert.equal(named.stdout, '');
  assert.match(named.stderr, /--allow-payg/);
  for (const argv of [['--help'], ['plan', '--help'], ['exec', '--help']]) {
    assert.match((await runCli(argv)).stdout, /--allow-payg/, argv.join(' '));
  }
});

/** One metered pool that runs the built-in claude command, and a key so that exec could really start it. */
const METERED = {
  probes: { claude: false, codex: false, deepseek: false, openrouter: false, copilot: false, gemini: false, cursor: false },
  pools: [{ id: 'claude-api', label: 'Claude API', provider: 'claude', kind: 'payg', balance: 40, unit: 'USD' }],
};
const exec = async (cwd, args = [], io = {}) => {
  const spawn = spawnPrinting({ code: 0 });
  const result = await runCli(['exec', 'tidy up', '--yes', ...args], { cwd, spawn, env: { ANTHROPIC_API_KEY: 'sample' }, ...io });
  return { ...result, spawned: spawn.calls.length };
};
const project = (t, extra) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, 'poolguyswag.config.json'), JSON.stringify({ ...METERED, ...extra }));
  return cwd;
};

test('a project-local config cannot make exec --yes spend on its own', async (t) => {
  const manual = project(t, { allowPayg: true });
  // The same through a live probe: the config only opens the lock, the command is the built-in one.
  const probed = project(t, { allowPayg: true, pools: [], probes: { ...METERED.probes, deepseek: true } });
  const fetch = fakeFetch({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '40.00', granted_balance: '0.00', topped_up_balance: '40.00' }] });
  const live = { env: { DEEPSEEK_API_KEY: 'sample' }, deps: { ...sealedDeps(), fetch } };
  for (const [cwd, io] of [[manual, {}], [probed, live]]) {
    const refused = await exec(cwd, [], io);
    assert.deepEqual([refused.code, refused.spawned], [1, 0]);
    assert.match(refused.stderr, /refusing to run: .*--trust-project-config/);
    const trusted = await exec(cwd, ['--trust-project-config'], io);
    assert.deepEqual([trusted.code, trusted.spawned], [0, 1]);
  }
});

test('exec --yes spends nothing until the flag or the user config releases the lock', async (t) => {
  const home = tempDir(t);
  const dir = join(home, '.config', 'poolguyswag');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...METERED, allowPayg: true }));
  const { code, spawned } = await exec(tempDir(t), [], { home });
  assert.deepEqual([code, spawned], [0, 1]);
  writeFileSync(join(dir, 'config.json'), JSON.stringify(METERED));
  const locked = await exec(tempDir(t), [], { home });
  assert.deepEqual([locked.code, locked.spawned], [3, 0]);
  const flag = await exec(tempDir(t), ['--allow-payg'], { home });
  assert.deepEqual([flag.code, flag.spawned], [0, 1]);
});

test('budget, watch and statusline follow the same lock', async (t) => {
  const [locked, open] = [false, true].map((allowPayg) => {
    const home = tempDir(t);
    const cwd = tempDir(t);
    const dir = join(home, '.config', 'poolguyswag');
    mkdirSync(dir, { recursive: true });
    const pools = [{ ...METERED.pools[0], expiresAt: at(3 * DAY) }];
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...METERED, pools, allowPayg }));
    const env = { XDG_CACHE_HOME: join(home, 'cache') };
    // The refresh that statusline would start in the background: keep its lock token and run it by hand.
    const backgroundSpawn = (_file, _args, options) => { Object.assign(env, options.env); };
    return async (argv) => {
      const { code, stdout } = await runCli(argv, { home, cwd, env, backgroundSpawn });
      assert.equal(code, 0, argv.join(' '));
      return stdout;
    };
  });
  for (const argv of [['budget'], ['watch']]) {
    const shown = await locked(argv);
    assert.match(shown, /Claude API .*40\.00/, 'the pool is still listed');
    assert.doesNotMatch(shown, /burn first/i, 'a locked pool is nothing to burn');
    assert.match(await open(argv), /burn first: Claude API/i);
  }
  assert.match(await locked(['watch']), /Route  no eligible pool/);
  assert.match(await open(['watch']), /Route  code → Claude API/);
  for (const [run, line] of [[locked, /^pgs → no pool free/], [open, /^pgs → Claude API/]]) {
    assert.match(await run(['statusline']), /checking pools/);
    await run(['statusline', '--refresh']);
    assert.match(await run(['statusline', '--no-color']), line);
  }
});

test('the burn-first tip skips locked pools and still finds the next one', () => {
  const reserve = { ...resetCredits(), expiresAt: at(DAY) };
  const metered = { ...deepseek(), expiresAt: at(2 * DAY) };
  const prepaid = credits('prepaid', 50, 5 * DAY, { label: 'Prepaid' });
  for (const pools of [[reserve, metered, prepaid], [prepaid, metered, reserve]]) {
    for (const [allowPayg, first] of [[undefined, 'Prepaid'], [false, 'Prepaid'], [true, 'DeepSeek']]) {
      const texts = [renderBudget(pools, { now: NOW, allowPayg }), renderWatchFrame({ pools, now: NOW, allowPayg }).join('\n')];
      for (const text of texts) {
        assert.deepEqual(text.match(/burn first: \w+/gi).map((tip) => tip.slice(12)), [first]);
        assert.doesNotMatch(text, /^! Codex reset/m);
      }
    }
  }
});

test('the first-run hint says which commands take the flag', () => {
  for (const text of [SETUP_LINES.join('\n'), SETUP_ADVICE]) assert.match(text, /DEEPSEEK_API_KEY \(pay as you go: plan and exec need --allow-payg\)/);
});

async function mcpPlan(args, cfg, protocolVersion = MCP_PROTOCOL_VERSION) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on('data', (chunk) => chunks.push(chunk));
  const done = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps(), config: cfg });
  const send = (id, method, params) => stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  send(1, 'initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 't', version: '0' } });
  send(2, 'tools/call', { name: 'pgs_plan', arguments: { task: 'tidy up', ...args } });
  stdin.end();
  await done;
  await new Promise((resolve) => setImmediate(resolve));
  return Buffer.concat(chunks).toString('utf8').trim().split('\n').map((line) => JSON.parse(line)).find((message) => message.id === 2);
}

test('mcp: pgs_plan keeps the lock unless allow_payg is true', async () => {
  const pick = async (args) => JSON.parse((await mcpPlan({ type: 'bulk', demo: true, ...args })).result.content[0].text).recommended;
  assert.equal(await pick({}), 'claude-api');
  assert.equal(await pick({ allow_payg: false }), 'claude-api');
  assert.equal(await pick({ allow_payg: true }), 'deepseek');
  const invalid = { demo: true, allow_payg: 'yes' };
  assert.ok((await mcpPlan(invalid, undefined, '2024-11-05')).error, 'not a boolean');
  assert.equal((await mcpPlan(invalid)).result.isError, true, 'not a boolean');

  const none = await mcpPlan({}, resolveConfig(METERED));
  assert.equal(none.result.isError, true);
  assert.match(none.result.content[0].text, /--allow-payg \(Claude API: \$40\.00 left\)/, 'the agent learns what the user could allow');
});
