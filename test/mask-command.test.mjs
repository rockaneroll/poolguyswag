// Secrets are hidden before a text is split, quoted, encoded or cut: afterwards they are no longer recognised.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatCommand, maskArgv } from '../src/command.mjs';
import { readWork } from '../src/handoff.mjs';
import { callMcpTool } from '../src/mcp-tools.mjs';
import { manualPool } from '../src/probes/manual.mjs';
import { redactDeep } from '../src/redact.mjs';
import { renderPlan } from '../src/render.mjs';
import { plan } from '../src/router.mjs';
import { env as gitEnv, handoff, repo, shell } from './handoff-repo.mjs';
import { runCli, sealedDeps, spawnPrinting, tempDir } from './helpers.mjs';

const VALUE = ['abcdefgh', 'ijklmnop'].join('');
const mask = (value) => redactDeep(value, { home: '' });

const writeConfig = (t, pool) => {
  const file = join(tempDir(t), 'cfg.json');
  writeFileSync(file, JSON.stringify({ probes: { claude: false, codex: false, deepseek: false }, pools: [{ id: 'p', balance: 40, kind: 'credits', unit: 'USD', ...pool }] }));
  return file;
};

test('a secret that a command template splits into several arguments is hidden whole', async (t) => {
  const env = { A_PASSWORD: 'alpha horse-battery-9 staple', B_KEY: 'horse-battery-9' };
  const cases = [
    ['runner --pass alpha horse-battery-9 staple {task}', 'say hi', ['runner', '--pass', '<redacted>', 'say hi'], "runner --pass '<redacted>' 'say hi'"],
    [['runner -H Bearer', 'opaque.horse-battery-9 {task}'].join(' '), 'say hi', ['runner', '-H', 'Bearer', '<redacted><redacted>', 'say hi'], "runner -H Bearer '<redacted><redacted>' 'say hi'"],
    ['runner -H Bearer {task} --end', VALUE, ['runner', '-H', 'Bearer', '<redacted>', '--end'], "runner -H Bearer '<redacted>' --end"],
  ];
  for (const [command, task, argv, line] of cases) {
    const flags = ['--show-task', '--config', writeConfig(t, { command })];
    const view = JSON.parse((await runCli(['plan', task, '--json', ...flags], { env })).stdout);
    assert.deepEqual([view.argv, view.command], [argv, line]);
    assert.ok((await runCli(['plan', task, ...flags], { env })).stdout.split('\n').includes(`Run   ${line}`));
    const spawn = spawnPrinting({ code: 0 });
    const real = await runCli(['exec', task, '--yes', ...flags], { env, spawn });
    assert.ok(`${real.stdout}${real.stderr}`.split('\n').includes(`running: ${line}`), real.stdout);
    assert.deepEqual(spawn.calls[0].args, command.split(' ').slice(1).map((word) => (word === '{task}' ? task : word)), 'the command itself gets the real words');
  }
});

test('a command template with very many words is still shown', () => {
  assert.equal(maskArgv(Array(300_000).fill('a'), mask).length, 300_000);
});

test('masking takes time in line with the length', () => {
  for (const unit of ['token:', `AIza${'b'.repeat(35)}`, 'AIza-', "token='", 'Bearer ', ['a', 'b.co '].join('@')]) {
    const text = unit.repeat(Math.ceil(300_000 / unit.length));
    const start = performance.now();
    mask(text);
    const ms = performance.now() - start;
    assert.ok(ms < 2000, `${unit}: ${ms} ms`);
  }
});

test('a task with several lines hides the same in the task line, the command line and --json', async (t) => {
  const short = ['hunt', 'er2'].join('');
  const tasks = [`A_TOKEN='${VALUE}'\nB_PASSWORD=${short}`, `fix login, password: ${short}\nThen restart`, `password: ${short}\r\n\tThen restart`, `say hi\n\tpassword: ${VALUE}\nbye now`];
  const flags = ['--show-task', '--config', writeConfig(t, { command: 'runner {task}' })];
  for (const task of tasks) {
    const spawn = spawnPrinting({ code: 0 });
    const printed = (await runCli(['exec', task, '--yes', ...flags], { spawn })).stdout;
    const { stdout } = await runCli(['plan', task, '--json', ...flags]);
    for (const text of [printed, stdout]) assert.ok(text.includes('<redacted>') && !text.includes(short) && !text.includes(VALUE), text);
    assert.deepEqual(spawn.calls[0].args, [task], 'the command itself gets the real task');
    assert.equal(JSON.parse(stdout).argv[1], JSON.parse(stdout).task);
  }
  const plain = 'first line\n\tsecond line\r\nthird';
  assert.equal(JSON.parse((await runCli(['plan', plain, '--json', ...flags])).stdout).task, plain, 'line breaks stay');
});

test('the shown command line keeps its quotes in pairs', () => {
  const tasks = [`log in with password="${VALUE}".`, `password='${VALUE}', then stop`, `{"password":"${VALUE}"}`, `it's token: ${['a', 'b.co'].join('@')}`, `password='${VALUE}`, `say "it's" api_key: '${VALUE}'`];
  const words = [...tasks.map((task) => [task]), ...[`${VALUE}'`, ...tasks].map((task) => ['password:', task])];
  const sh = shell();
  for (const some of words) {
    const line = mask(formatCommand(maskArgv(['printf', '%s\\n', ...some, '--tail'], mask)));
    assert.ok(!line.includes(VALUE), line);
    const printed = execFileSync(sh, ['-c', line.replaceAll('<redacted>', 'X')], { encoding: 'utf8' });
    assert.ok(printed.endsWith('\n--tail\n'), `${line} -> ${printed}`);
  }
});

test('masking a second time changes nothing, and a value is hidden to its end', () => {
  const cases = {
    [`password="${VALUE}".`]: 'password="<redacted>".',
    [`password='${VALUE}' x`]: "password='<redacted>' x",
    [`password='${VALUE}'${VALUE}`]: "password='<redacted>",
    [`password='hunter2go'\\''${VALUE}' x`]: "password='<redacted>' x",
    [`{"password":"hunter2go\\"!${VALUE}"} x`]: '{"password":"<redacted>"} x',
    [`password='hunter2go''${VALUE}' x`]: "password='<redacted>' x",
    [`password="hunter2go"$${VALUE} x`]: 'password="<redacted> x',
    [`password="${VALUE}, x"`]: 'password="<redacted>, x"',
    [`password=${VALUE}; ls`]: 'password=<redacted>; ls',
    [`say "password=${VALUE}!" x`]: 'say "password=<redacted>" x',
    [`<a t="password=${VALUE}?"> x`]: '<a t="password=<redacted>"> x',
    [`AIza-sk-${'Zq7'.repeat(12)}`]: '<redacted>',
    ["password='!!!!!!!!!!' x"]: "password='<redacted>' x",
    [`secret: password='${VALUE}'`]: "secret: <redacted>'",
    [`secret: a.password="'${VALUE}`]: 'secret: <redacted>',
    [`secret: password: ${VALUE}`]: 'secret: <redacted> <redacted>',
    [`bearer token: GITHUB_TOKEN = ${VALUE}`]: 'bearer <redacted>: <redacted> = <redacted>',
    [`Bearer token: ACCESS_TOKEN: "${VALUE}"`]: 'Bearer <redacted>: <redacted> "<redacted>"',
    [`Bearer Bearer ${VALUE}`]: 'Bearer <redacted> <redacted>',
    [`Bearer password='${VALUE}'`]: "Bearer <redacted>'<redacted>'",
    [`token=Authorization:Bearer ${VALUE}`]: 'token=<redacted> <redacted>',
    [`<a href="/r?token=${VALUE}">password: ${VALUE}</a> x`]: '<a href="/r?token=<redacted> <redacted> x',
    [`token=${VALUE}'password='))))))))'`]: "token=<redacted>'",
    [`{"note":"password=${VALUE}\\""}`]: '{"note":"password=<redacted>\\""}',
    [['Bearer', `x.sk-abcdefgh.${VALUE}`].join(' ')]: 'Bearer <redacted>',
    [`sk-my-token=${VALUE}`]: '<redacted>=<redacted>',
    [`token: ${['a', 'b.co'].join('@')}`]: 'token: <redacted>',
  };
  for (const [text, shown] of Object.entries(cases)) {
    assert.equal(mask(text), shown, text);
    assert.equal(mask(shown), shown, 'a second time');
    assert.ok(mask(`'${shown}' --tail`).endsWith("' --tail"), `the quote behind ${shown} stays`);
  }
});

test('every output hides the same: Task line, --json, budget and handoff note', async (t) => {
  const secrets = [`secret: password='${VALUE}'`, `the bearer token: GITHUB_TOKEN = ${VALUE}`, `password='hunter2go'\\''${VALUE}'`, `{"password":"hunter2go\\"!${VALUE}"}`, `password='hunter2go''${VALUE}'`];
  const cwd = repo(t);
  for (const text of secrets) {
    const flags = ['--config', writeConfig(t, { command: 'runner {task}', note: text })];
    const json = JSON.parse((await runCli(['plan', text, '--show-task', '--json', ...flags])).stdout);
    assert.deepEqual([json.task, json.argv], [mask(text), ['runner', mask(text)]]);
    for (const args of [['plan', text, '--show-task', ...flags], ['budget', '--json', ...flags], ['handoff', text]]) {
      const { stdout } = await runCli(args, { cwd, home: cwd, env: gitEnv });
      assert.ok(stdout.includes('<redacted>') && !stdout.includes(VALUE), stdout);
    }
  }
});

test('renderPlan hides a quoted secret in a decision that was not masked before', () => {
  const pools = [manualPool({ id: 'p', kind: 'credits', balance: 40, unit: 'USD', command: 'runner {task}' })];
  const text = renderPlan(plan({ task: `use password='${VALUE}' now`, pools }), { showTask: true, mask });
  assert.ok(text.split('\n').includes("Run   runner 'use password='\\''<redacted>'\\'' now'"), text);
});

test('handoff hides a secret with several short lines in the note', async (t) => {
  const { stdout } = await handoff(repo(t), ['key is first-aaa\nsecond-bbb end\nnext line'], { env: { ...gitEnv, MY_SECRET: 'first-aaa\nsecond-bbb' } });
  assert.match(stdout, /\nkey is <redacted> end\nnext line\n/);
});

test('handoff hides a secret in a git error before the error is cut', async (t) => {
  const secret = `deploykey-${'Q7'.repeat(20)}`;
  const spawn = spawnPrinting({ code: 128, stderr: `fatal: ${'x'.repeat(175)} ${secret} ${'y'.repeat(99)}` });
  await assert.rejects(
    readWork({ cwd: tempDir(t), env: gitEnv, spawn, mask: (text) => redactDeep(text, { secrets: [secret], home: '' }) }),
    (error) => /git status failed: fatal: x+ <redacted/.test(error.message) && !/deploykey|y{9}/.test(error.message),
  );
});

test('pgs_budget hides a secret in a pool url that the url parser would encode', async () => {
  let secret = 'fake{abc}|0123456789';
  const urlOf = async (url) => {
    const config = { probes: {}, thresholds: {}, pools: [{ id: 'p', kind: 'credits', balance: 10, unit: 'USD', url }] };
    const result = await callMcpTool('pgs_budget', {}, { config, deps: sealedDeps(), redactOpts: { secrets: [secret], home: '' } });
    return JSON.parse(result.content[0].text).pools.find(({ id }) => id === 'p').url;
  };
  assert.equal(await urlOf(`https://example.com/${secret}?x=1`), 'https://example.com/<redacted>');
  assert.equal(await urlOf('https://example.com/a b?x=1'), 'https://example.com/a%20b', 'any other url stays encoded');
  for (const url of ['https://example.com/100%', 'https://example.com/caf%E9/a%zz']) assert.equal(await urlOf(url), url, 'not UTF-8');
  secret = 'gr\u00fc\u00dfe-0123456789';
  assert.equal(await urlOf(`https://example.com/${secret}/a`), 'https://example.com/<redacted>/a', 'not ASCII');
  secret = '{abc}|0123456789';
  assert.equal(await urlOf(`https://example.com/%E9${secret}`), 'https://example.com/%E9<redacted>', 'right behind a byte that is not UTF-8');
  secret = 'Zq7/Kp+Wx93==';
  assert.equal(await urlOf(`https://example.com/${encodeURIComponent(secret)}/a`), 'https://example.com/<redacted>/a');
  secret = 'abc%7Bdef12345';
  assert.equal(await urlOf(`https://example.com/api_key=${VALUE}/${secret}`), 'https://example.com/api_key=<redacted>');
  assert.equal(await urlOf(`https://example.com/${secret}/sk-%61${VALUE}`), 'https://example.com/<redacted>/<redacted>');
});
