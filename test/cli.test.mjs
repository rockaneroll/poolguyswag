// CLI: argument parsing, main() with injected I/O, the real bin with --demo, the skill.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { UsageError, parseArgs } from '../src/args.mjs';
import { installSkill, readSkill } from '../src/skill.mjs';
import { BIN, DAY, HOUR, at, fixture, runCli, spawnPrinting, tempDir } from './helpers.mjs';

const ANSI = /\u001b\[/;
const usageError = (pattern) => (error) => error instanceof UsageError && pattern.test(error.message);

/** Run the real executable. Only ever with --demo, so nothing is probed or executed. */
function runBin(t, args) {
  assert.ok(args.includes('--demo'), 'the bin is only spawned with --demo');
  const dir = tempDir(t);
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: dir, env: { PATH: '', HOME: dir } });
  return { status, stdout, stderr };
}

test('parseArgs: commands, flags, values and positionals', () => {
  assert.deepEqual(parseArgs(['budget', '--json']), { command: 'budget', flags: { json: true }, positionals: [] });
  assert.deepEqual(parseArgs(['plan', 'fix', 'the', 'bug', '--type', 'review', '--complexity=complex', '--pool', 'codex', '--allow-reserve']), {
    command: 'plan',
    flags: { type: 'review', complexity: 'complex', pool: 'codex', 'allow-reserve': true },
    positionals: ['fix', 'the', 'bug'],
  });
  assert.deepEqual(parseArgs(['--demo', 'exec', 'go', '-y', '-n']).flags, { demo: true, yes: true, 'dry-run': true });
  assert.deepEqual(parseArgs(['plan', '--', '--not-a-flag', 'x']).positionals, ['--not-a-flag', 'x']);
  assert.deepEqual(parseArgs(['-V']), { command: undefined, flags: { version: true }, positionals: [] });
  assert.deepEqual(parseArgs(['plan', '--bogus', '-h']).flags, { help: true }, '--help is always reachable');
});

test('parseArgs: mistakes come back as helpful usage errors', () => {
  assert.throws(() => parseArgs(['budget', '--jsno']), usageError(/unknown option for "budget" \(did you mean `--json`\?\)/));
  assert.throws(() => parseArgs(['budget', '--yes']), usageError(/option only applies to: exec/));
  assert.throws(() => parseArgs(['plan', 'x', '--type']), usageError(/option "--type" needs a value/));
  assert.throws(() => parseArgs(['plan', 'x', '--json=1']), usageError(/option "--json" does not take a value/));
  assert.throws(() => parseArgs(['budgt']), usageError(/unknown command \(did you mean `budget`\?\)/));
});

test('main: --version, --help and usage errors (exit 2)', async () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(await runCli(['--version']), { code: 0, stdout: `poolguyswag ${version}\n`, stderr: '' });
  for (const argv of [[], ['--help'], ['-h'], ['help'], ['help', 'nonsense']]) {
    const { code, stdout } = await runCli(argv);
    assert.equal(code, 0);
    assert.match(stdout, /Usage: poolguyswag <command> \[options\]/);
  }
  const pages = { budget: /--acp\s+ACP "Quotas and Limits" snapshot \(Draft, unstable\)/, plan: /--allow-reserve/, exec: /--yes\s+really run the command/, skill: /--install <target>/ };
  for (const [command, expected] of Object.entries(pages)) {
    for (const argv of [[command, '--help'], ['help', command], [command, '--bogus', '-h']]) {
      const { code, stdout } = await runCli(argv);
      assert.equal(code, 0);
      assert.ok(stdout.startsWith(`Usage: poolguyswag ${command} `), `help per command: ${argv.join(' ')}`);
      assert.match(stdout, expected);
      for (const line of stdout.split('\n')) assert.ok(line.length <= 80, `too wide: ${line}`);
    }
  }
  const cases = [
    [['budget', '--frobnicate'], /unknown option for "budget"/],
    [['budget', '--demo', '--json', '--acp'], /choose one of --json or --acp/],
    [['plan', '--demo'], /missing task/],
    [['plan', 'x', '--demo', '--type', 'poetry'], /--type must be one of: code, review, research, bulk, image/],
    [['plan', 'x', '--demo', '--pool', 'nope'], /unknown pool \(value not shown\)/],
    [['skill', '--install', 'emacs'], /unknown install target \(use: claude, codex\)/],
  ];
  for (const [argv, expected] of cases) {
    const { code, stdout, stderr } = await runCli(argv);
    assert.equal(code, 2, argv.join(' '));
    assert.equal(stdout, '');
    assert.match(stderr, expected);
    assert.match(stderr, /Run "poolguyswag --help" for usage\./);
  }
  const missing = await runCli(['budget', '--config', 'missing.json']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /config file not found/);
});

test('budget --pool: the table and its recommendations use only the selected pool', async () => {
  const { code, stdout } = await runCli(['budget', '--demo', '--pool', 'codex']);
  assert.equal(code, 0);
  assert.match(stdout, /· 1 pool ·/);
  assert.match(stdout, /^Codex Plus\s+5h/m);
  assert.doesNotMatch(stdout, /Claude|DeepSeek|Burn first/);
});

test('budget --pool: JSON and ACP keep the selected entry and snapshot metadata', async () => {
  for (const [format, id] of [['--json', 'id'], ['--acp', 'poolId']]) {
    const args = ['budget', '--demo', format];
    const full = JSON.parse((await runCli(args)).stdout);
    const { code, stdout } = await runCli([...args, '--pool=codex']);
    assert.equal(code, 0);
    const codex = full.pools.find((pool) => pool[id] === 'codex');
    assert.deepEqual(JSON.parse(stdout), { ...full, pools: [codex] });
  }
});

test('budget --pool: reject partial notifications and list known ids for unknown pools', async () => {
  const args = ['budget', '--demo', '--pool'];
  const rpc = await runCli([...args, 'codex', '--acp', '--jsonrpc']);
  assert.deepEqual([rpc.code, rpc.stdout], [2, '']);
  assert.match(rpc.stderr, /--pool.*--jsonrpc/);

  const unknown = await runCli([...args, 'MixedCaseMarker', '--json']);
  assert.deepEqual([unknown.code, unknown.stdout], [2, '']);
  assert.match(unknown.stderr, /unknown pool .*known pools: claude-plan, codex, deepseek, claude-api/);
  assert.doesNotMatch(unknown.stderr, /MixedCaseMarker/);
});

test('watch --pool: one pool of bars, same route, unknown id is a usage error', async () => {
  const all = await runCli(['watch', '--demo']);
  const one = await runCli(['watch', '--demo', '--pool', 'codex']);
  assert.equal(one.code, 0);
  assert.match(one.stdout, /Codex Plus/);
  assert.doesNotMatch(one.stdout, /Claude Max plan|DeepSeek/);
  const route = (out) => out.match(/^Route.*$/m)?.[0];
  assert.equal(route(one.stdout), route(all.stdout));
  const unknown = await runCli(['watch', '--demo', '--pool', 'nope']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown pool .*known pools: claude-plan, codex, deepseek, claude-api/);
});

test('main: a configured reserve pool is refused without --allow-reserve (exit 2)', async (t) => {
  const file = join(tempDir(t), 'poolguyswag.config.json');
  const probes = { claude: false, codex: false, deepseek: false };
  const pools = [{ id: 'emergency-credits', label: 'Emergency credits', kind: 'reserve', balance: 1, unit: 'resets' }];
  writeFileSync(file, JSON.stringify({ probes, pools }));
  const { code, stdout, stderr } = await runCli(['plan', 'x', '--config', file, '--pool', 'emergency-credits']);
  assert.equal(code, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /reserve pool .* --allow-reserve/);
  assert.match(stderr, /Run "poolguyswag --help" for usage\./);
});

test('main: counted credits and reserve pools render as bare numbers', async (t) => {
  const file = join(tempDir(t), 'poolguyswag.config.json');
  const probes = { claude: false, codex: false, deepseek: false };
  // runCli pins the clock to NOW, so the expiry is built at runtime from that instant (Date.now() would not give 13d).
  const expiresAt = at(13 * DAY + HOUR);
  const pools = [
    { id: 'team-credits', label: 'Codex credits', kind: 'credits', balance: 120, unit: 'credits' },
    { id: 'emergency-resets', label: 'Codex reset credits', kind: 'reserve', balance: 1, unit: 'resets', expiresAt },
  ];
  writeFileSync(file, JSON.stringify({ probes, pools }));
  const { code, stdout } = await runCli(['budget', '--config', file]);
  assert.equal(code, 0);
  // A short non-currency unit becomes the METER tag, so LEFT is the bare count: no symbol, no unit suffix.
  assert.match(stdout, /^Codex credits\s+credits\s+—\s+120\s+—\s+CALM$/m);
  assert.match(stdout, /^Codex reset credits\s+resets\s+—\s+1\s+expires in 13d\s+EXPIRING$/m);
});

test('main: color only on a terminal, never with --no-color or NO_COLOR', async () => {
  assert.match((await runCli(['budget', '--demo'], { tty: true })).stdout, ANSI);
  assert.doesNotMatch((await runCli(['budget', '--demo'])).stdout, ANSI);
  assert.doesNotMatch((await runCli(['budget', '--demo', '--no-color'], { tty: true })).stdout, ANSI);
  assert.doesNotMatch((await runCli(['budget', '--demo'], { tty: true, env: { NO_COLOR: '1' } })).stdout, ANSI);
});

test('main: live budget and plan with nothing installed (sealed probes)', async () => {
  const budget = await runCli(['budget']);
  assert.equal(budget.code, 0);
  assert.match(budget.stdout, /Claude plan\s+not installed — claude CLI not found on PATH\s+UNKNOWN/);
  assert.match(budget.stdout, /DeepSeek\s+not configured — set DEEPSEEK_API_KEY to enable\s+UNKNOWN/);
  const plan = await runCli(['plan', 'anything']);
  assert.equal(plan.code, 3, 'exit 3: no eligible pool');
  assert.match(plan.stdout, /Use {3}no eligible pool/);
});

test('main: exec is a dry run without --yes and runs the injected spawn with it', async (t) => {
  const dir = tempDir(t);
  const pools = [{ id: 'team-credits', label: 'Team credits', kind: 'credits', balance: 40, unit: 'USD', command: 'runner --go {task}' }];
  writeFileSync(join(dir, 'poolguyswag.config.json'), JSON.stringify({ pools }));
  const spawn = spawnPrinting({ code: 5 });

  const dry = await runCli(['exec', 'do the thing', '--show-task'], { cwd: dir, spawn });
  assert.equal(dry.code, 0);
  assert.match(dry.stdout, /Run {3}runner --go 'do the thing'\n[^]*dry run: nothing executed \(pass --yes to run\)\n$/);
  assert.equal((await runCli(['exec', 'do the thing', '--yes', '--dry-run'], { cwd: dir, spawn })).code, 0);
  assert.equal(spawn.calls.length, 0);

  const real = await runCli(['exec', 'do the thing', '--yes', '--trust-project-config', '--json'], { cwd: dir, spawn });
  assert.equal(real.code, 5, 'the exit code of the command');
  assert.deepEqual([spawn.calls[0].command, spawn.calls[0].args], ['runner', ['--go', 'do the thing']]);
  assert.equal(JSON.parse(real.stdout).dryRun, false, 'stdout stays pure JSON');
});

test('bin budget --demo: an 80-column table without ANSI, with live countdowns', (t) => {
  const { status, stdout, stderr } = runBin(t, ['budget', '--demo']);
  assert.deepEqual([status, stderr], [0, '']);
  const lines = stdout.trimEnd().split('\n');
  assert.match(lines[0], /^poolguyswag · 4 pools · checked \d\d:\d\d · demo data$/);
  assert.match(lines[2], /^POOL\s+METER\s+USED\s+LEFT\s+RESETS\/EXPIRES\s+STATUS$/);
  assert.match(stdout, /^Claude Max plan\s+5h\s+██████░░\s+74%\s+26%\s+in 1h 12m\s+TIGHT$/m);
  assert.doesNotMatch(stdout, /^Codex credits\s/m, 'the Codex credits pool is gone');
  assert.doesNotMatch(stdout, /^Codex reset credits\s/m, 'the Codex reset credits pool is gone');
  assert.match(stdout, /^DeepSeek\s.*\s—\s.*150.*\s—\s+CALM$/m, 'unknown values render as —');
  assert.match(stdout, /^Claude API credits\s.*80.*\sexpires in 13d\s+EXPIRING$/m);
  assert.equal(lines.at(-1), 'Burn first: Claude API credits — $80.00 left, expires in 13d');
  assert.doesNotMatch(stdout, ANSI);
  for (const line of lines) assert.ok([...line].length <= 80, `too wide: ${line}`);
});

test('bin budget --demo --json / --acp / --acp --jsonrpc', (t) => {
  const json = JSON.parse(runBin(t, ['budget', '--demo', '--json']).stdout);
  assert.deepEqual([json.version, json.demo, json.pools.length], ['0.2.4', true, 4]);
  assert.deepEqual(json.pools.map((p) => p.status), ['TIGHT', 'CALM', 'CALM', 'EXPIRING']);

  const acp = JSON.parse(runBin(t, ['budget', '--demo', '--acp']).stdout);
  assert.deepEqual(Object.keys(acp), ['pools', '_meta']);
  assert.deepEqual(acp.pools.map((p) => p.poolId), ['claude-plan', 'codex', 'deepseek', 'claude-api']);

  const rpc = JSON.parse(runBin(t, ['budget', '--demo', '--acp', '--jsonrpc']).stdout);
  assert.deepEqual([rpc.jsonrpc, rpc.method, rpc.params.pools.length], ['2.0', 'quota/status_update', 4]);
});

test('bin plan / exec --demo: decision, reasons, and never an execution', (t) => {
  const text = runBin(t, ['plan', 'refactor the auth module', '--complexity', 'complex', '--demo', '--no-color', '--show-task']);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /^Use {3}Claude API credits \(claude-api\) · EXPIRING$/m);
  assert.match(text.stdout, /^Run {3}claude -p 'refactor the auth module'$/m);
  assert.match(text.stdout, /blocked: 5h window 74% used \(>=70%\) — heavy/);
  for (const line of text.stdout.split('\n')) assert.ok([...line].length <= 80, `too wide: ${line}`);

  const image = JSON.parse(runBin(t, ['plan', 'draw a logo', '--type', 'image', '--demo', '--json', '--show-task']).stdout);
  assert.deepEqual([image.chosen.poolId, image.command, image.demo], ['codex', "codex exec 'draw a logo'", true]);

  const exec = runBin(t, ['exec', 'refactor the auth module', '--demo', '--yes']);
  assert.equal(exec.status, 0);
  assert.match(exec.stdout, /note: --yes is ignored with --demo\n[^]*dry run: nothing executed \(pass --yes to run\)\n$/);
  assert.equal(runBin(t, ['budget', '--demo', '--bogus']).status, 2);
});

test('skill: --print shows the SKILL.md that tells agents how to route', async () => {
  const skill = readSkill();
  assert.match(skill.replaceAll('\r\n', '\n'), /^---\nname: poolguyswag\ndescription: .+\n---\n/);
  assert.match(skill, /node bin\/poolguyswag\.mjs plan "<task>" --type .* --complexity .* --json/);
  assert.doesNotMatch(skill, /npx poolguyswag/); // an agent must not fetch it on its own
  assert.match(skill, /Never use reserve credits/);
  assert.match(skill, /Switch pool, not model/);
  assert.deepEqual(await runCli(['skill', '--print']), { code: 0, stdout: skill, stderr: '' });
  assert.deepEqual(fixture('claude-usage').typical.stdout.type, 'result'); // fixtures stay loadable
});

test('skill: --install copies to the agent directory and never overwrites silently', async (t) => {
  const home = tempDir(t);
  const claudeFile = join(home, '.claude', 'skills', 'poolguyswag', 'SKILL.md');
  assert.deepEqual(await runCli(['skill', '--install', 'claude'], { home }), { code: 0, stdout: `skill installed: ${join('~', '.claude', 'skills', 'poolguyswag', 'SKILL.md')}\n`, stderr: '' });
  assert.equal(readFileSync(claudeFile, 'utf8'), readSkill());
  assert.match((await runCli(['skill', '--install', 'claude'], { home })).stdout, /^skill unchanged: /);

  writeFileSync(claudeFile, 'my own notes');
  const refused = await runCli(['skill', '--install', 'claude'], { home });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /already exists and differs; pass --force to overwrite it/);
  assert.equal(readFileSync(claudeFile, 'utf8'), 'my own notes');
  assert.match((await runCli(['skill', '--install', 'claude', '--force'], { home })).stdout, /^skill overwritten: /);
  assert.equal(readFileSync(claudeFile, 'utf8'), readSkill());

  assert.equal(installSkill({ target: 'codex', home }).file, join(home, '.codex', 'skills', 'poolguyswag', 'SKILL.md'));
  const dest = join(home, 'elsewhere');
  assert.equal((await runCli(['skill', '--install', 'codex', '--dest', dest], { home })).code, 0);
  assert.ok(existsSync(join(dest, 'SKILL.md')));
});
