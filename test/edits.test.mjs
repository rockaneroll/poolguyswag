// --allow-edits: a one-shot run may change files only when the user says so.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG, resolveConfig } from '../src/config.mjs';
import { editNotice, withEdits } from '../src/edits.mjs';
import { plan } from '../src/router.mjs';
import { NOW, ROOT, claudePlan, codex, deepseek, runCli, spawnPrinting, tempDir } from './helpers.mjs';

const TASK = 'fix the flaky test';
const EXPECTED = {
  'claude-plan': ['claude', '--permission-mode', 'acceptEdits', '-p', TASK],
  'claude-api': ['claude', '--permission-mode', 'acceptEdits', '-p', TASK],
  codex: ['codex', 'exec', '--sandbox', 'workspace-write', TASK],
  gemini: ['gemini', '--approval-mode', 'auto_edit', '-p', TASK],
  copilot: ['copilot', '--allow-tool=write', '-p', TASK],
};
const UNCHANGED = ['deepseek', 'openrouter', 'cursor'];
/** What becomes of a template that a pool got from `commands`. */
const ANY = { id: 'any', canRun: ['code'] };
const using = (template) => ({ commands: { any: template } });
const editsOf = (template) => withEdits(ANY, using(template));
const OPTION = /acceptEdits|workspace-write|auto_edit|allow-tool/;
const ASK = /^note: (\w+) may refuse to edit files in this run, .*--allow-edits lets it$/m;

/** A config with every probe off and one Codex credit pool, on the built-in command unless one is given. */
function configWith(t, command, fields = {}) {
  const file = join(tempDir(t), 'config.json');
  const probes = Object.fromEntries(Object.keys(DEFAULT_CONFIG.probes).map((name) => [name, false]));
  const pools = [{ id: 'mine', label: 'Mine', provider: 'codex', balance: 90, canRun: ['code', 'review', 'bulk', 'image'], ...(command ? { command } : {}), ...fields }];
  writeFileSync(file, JSON.stringify({ probes, pools }));
  return file;
}
async function live(t, { command, args = [], fields, env = {} } = {}) {
  const spawn = spawnPrinting();
  const config = configWith(t, command, fields);
  const result = await runCli(['exec', TASK, '--yes', '--config', config, ...args], { spawn, env });
  return { ...result, argv: spawn.calls.map((call) => [call.command, ...call.args]) };
}

test('every built-in command is covered: it gets its option, or it is on the unchanged list', () => {
  assert.deepEqual([...Object.keys(EXPECTED), ...UNCHANGED].sort(), Object.keys(DEFAULT_CONFIG.commands).sort());
  for (const [id, template] of Object.entries(DEFAULT_CONFIG.commands)) {
    const words = editsOf(template).split(' ').map((word) => (word === '{task}' ? TASK : word));
    if (EXPECTED[id]) assert.deepEqual(words, EXPECTED[id], id);
    else assert.equal(editsOf(template), template, id);
    assert.doesNotMatch(template, OPTION, `${id}: the default never allows edits`);
  }
});

test('plan: only allowEdits === true adds the option, and it does not change the choice', () => {
  const base = { task: TASK, pools: [claudePlan(), codex()], config: resolveConfig(undefined), now: NOW };
  const without = plan(base);
  assert.deepEqual(without.argv, ['claude', '-p', TASK]);
  for (const value of [false, undefined, null, 'true', 1]) assert.deepEqual(plan({ ...base, allowEdits: value }), without);
  const { argv, command, ...rest } = plan({ ...base, allowEdits: true });
  const { argv: argvBefore, command: commandBefore, ...before } = without;
  assert.deepEqual(argv, EXPECTED['claude-plan']);
  assert.equal(command, `claude --permission-mode acceptEdits -p '${TASK}'`);
  assert.notEqual(command, commandBefore);
  assert.notDeepEqual(argv, argvBefore);
  assert.deepEqual(rest, before);
  assert.deepEqual(plan({ ...base, allowEdits: true, pool: 'codex' }).argv, EXPECTED.codex);
});

test('exec --yes alone runs the plain command and says how to allow edits', async (t) => {
  const { code, stdout, argv } = await live(t);
  assert.equal(code, 0);
  assert.deepEqual(argv, [['codex', 'exec', TASK]]);
  assert.equal(ASK.exec(stdout)?.[1], 'codex');
});

test('exec --yes --allow-edits runs the command with the option and names it', async (t) => {
  const { stdout, argv } = await live(t, { args: ['--allow-edits'] });
  assert.deepEqual(argv, [EXPECTED.codex]);
  assert.match(stdout, /^note: --allow-edits lets codex change files without asking \(--sandbox workspace-write\); a Codex permission profile, with its deny rules, is not used in this run$/m);
  assert.doesNotMatch(stdout, ASK);
});

test('--allow-edits is not a --yes: without --yes nothing runs', async (t) => {
  const { code, stdout } = await runCli(['exec', TASK, '--allow-edits', '--config', configWith(t)]);
  assert.equal(code, 0);
  assert.match(stdout, /^dry run: nothing executed/m);
});

test('a custom command is never changed, not even one spelled like a built-in one', async (t) => {
  const own = [
    'my-agent {task}', 'codex exec {task}', 'codex exec --sandbox read-only {task}',
    'claude -p {task}', 'claude -p --model x {task}', 'gemini -p --model x {task}', 'copilot -p {task} --model x',
  ];
  for (const command of own) {
    const { stdout, argv } = await live(t, { command, args: ['--allow-edits'], fields: { provider: 'manual' }, env: { ANTHROPIC_API_KEY: 'x'.repeat(20) } });
    assert.deepEqual(argv, [command.split(' ').map((word) => (word === '{task}' ? TASK : word))], command);
    assert.match(stdout, /^note: --allow-edits does not change this command; it only works with the built-in/m);
    assert.doesNotMatch(stdout, /change files without asking/);
  }
  const { stdout } = await live(t, { command: 'my-agent {task}' });
  assert.doesNotMatch(stdout, /^note:.*edit/m);
});

test('a custom command on one pool leaves the built-in command of another alone', async (t) => {
  const config = configWith(t, 'my-agent {task}', { id: 'own' });
  const parsed = JSON.parse(readFileSync(config, 'utf8'));
  parsed.pools.push({ ...parsed.pools[0], id: 'mine', command: undefined });
  writeFileSync(config, JSON.stringify(parsed));
  const spawn = spawnPrinting();
  await runCli(['exec', TASK, '--yes', '--allow-edits', '--pool', 'mine', '--config', config], { spawn });
  assert.deepEqual(spawn.calls.map((call) => [call.command, ...call.args]), [EXPECTED.codex]);
});

test('the notice: which tasks and commands get one, and the option it names', () => {
  const { commands } = DEFAULT_CONFIG;
  for (const [id, option] of Object.entries({
    'claude-plan': '--permission-mode acceptEdits', codex: '--sandbox workspace-write', gemini: '--approval-mode auto_edit', copilot: '--allow-tool=write',
  })) {
    const name = commands[id].split(' ')[0];
    for (const type of ['code', 'bulk', 'image']) assert.equal(ASK.exec(editNotice(ANY, using(commands[id]), { type }))?.[1], name, `${id} ${type}`);
    for (const type of ['review', 'research']) assert.equal(editNotice(ANY, using(commands[id]), { type }), undefined, `${id} ${type}`);
    assert.ok(editNotice(ANY, using(commands[id]), { type: 'code', allowEdits: true }).startsWith(`note: --allow-edits lets ${name} change files without asking (${option})`), id);
    assert.equal(/deny rules/.test(editNotice(ANY, using(commands[id]), { allowEdits: true })), id === 'codex', id);
  }
  for (const allowEdits of [true, false]) assert.equal(editNotice(ANY, using(undefined), { type: 'code', allowEdits }), undefined);
});

test('--allow-edits opens no other lock', async (t) => {
  const flag = '--allow-edits';
  const cases = {
    'another pool than expected': { args: [flag, '--expect', 'other'], code: 1 },
    'a dry run': { args: [flag, '--dry-run'], code: 0 },
    'demo data': { args: [flag, '--demo'], code: 0 },
    'a pay-as-you-go pool': { args: [flag], fields: { kind: 'payg' }, code: 3 },
    'a reserve pool': { args: [flag], fields: { kind: 'reserve' }, code: 3 },
    'claude credits without an API key': { args: [flag], fields: { provider: 'claude' }, code: 1 },
  };
  for (const [name, { code, ...options }] of Object.entries(cases)) {
    const result = await live(t, options);
    assert.deepEqual([result.code, result.argv], [code, []], name);
  }
  const base = { task: TASK, pools: [deepseek()], now: NOW, allowEdits: true };
  assert.equal(plan({ ...base, config: resolveConfig(undefined) }).chosen, null);
});

test('there is no config key for it', () => {
  const config = { ...resolveConfig(undefined), allowEdits: true, 'allow-edits': true };
  assert.deepEqual(plan({ task: TASK, pools: [codex()], config, now: NOW }).argv, ['codex', 'exec', TASK]);
});

test('plan --allow-edits --show-task shows the command exec would run', async (t) => {
  const { stdout } = await runCli(['plan', TASK, '--allow-edits', '--show-task', '--config', configWith(t)]);
  assert.match(stdout, /^Run {3}codex exec --sandbox workspace-write 'fix the flaky test'$/m);
});

test('a task that only reads gets no notice about edits', async (t) => {
  const { stdout } = await live(t, { args: ['--type', 'review'] });
  assert.doesNotMatch(stdout, /allow-edits/);
});

test('exec --json: the notice goes to stderr and stdout stays JSON', async (t) => {
  const { stdout, stderr } = await live(t, { args: ['--json', '--allow-edits'] });
  assert.equal(JSON.parse(stdout).chosen.poolId, 'mine');
  assert.match(stderr, /^note: --allow-edits lets codex/m);
});

test('a project-local command still needs --trust-project-config', async (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, 'poolguyswag.config.json'), readFileSync(configWith(t, 'codex exec {task} --mine')));
  const spawn = spawnPrinting();
  const { code, stderr } = await runCli(['exec', TASK, '--yes', '--allow-edits'], { cwd, spawn });
  assert.equal(code, 1);
  assert.match(stderr, /--trust-project-config/);
  assert.equal(spawn.calls.length, 0);
});

test('the help pages list the flag, and the agent skill asks for the user\'s agreement', async () => {
  for (const argv of [['--help'], ['plan', '--help'], ['exec', '--help']]) {
    assert.match((await runCli(argv)).stdout, /^ {2}--allow-edits /m, argv.join(' '));
  }
  const skill = readFileSync(join(ROOT, 'skills', 'poolguyswag', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(skill, /`--allow-edits`[^`]*(`[^`]*`[^`]*)*Add it to `exec` only when the user agrees/);
});

test('the docs name the option of each command', () => {
  const page = readFileSync(join(ROOT, 'docs', 'commands.md'), 'utf8');
  for (const option of ['--permission-mode acceptEdits', '--sandbox workspace-write', '--approval-mode auto_edit', '--allow-tool=write']) {
    assert.ok(page.includes(`\`${option}\``), option);
  }
});
