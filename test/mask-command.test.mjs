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
import { env as gitEnv, handoff, repo } from './handoff-repo.mjs';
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

test('the shown command line keeps its quotes in pairs', () => {
  const tasks = [`log in with password="${VALUE}".`, `password='${VALUE}', then stop`, `{"password":"${VALUE}"}`, `it's token: ${['a', 'b.co'].join('@')}`, `password='${VALUE}`, `say "it's" api_key: '${VALUE}'`];
  for (const task of tasks) {
    for (const words of [[], ['password:']]) {
      const line = mask(formatCommand(maskArgv(['printf', '%s\\n', ...words, task, '--tail'], mask)));
      assert.ok(!line.includes(VALUE), line);
      const printed = execFileSync('/bin/sh', ['-c', line.replaceAll('<redacted>', 'X')], { encoding: 'utf8' });
      assert.ok(printed.endsWith('\n--tail\n'), `${line} -> ${printed}`);
    }
  }
});

test('masking a second time changes nothing, and a value is hidden to its end', () => {
  const cases = {
    [`password="${VALUE}".`]: 'password=<redacted>.',
    [`password='${VALUE}' x`]: 'password=<redacted> x',
    [`password='${VALUE}'${VALUE}`]: 'password=<redacted>',
    [`password="${VALUE}, x"`]: 'password="<redacted>, x"',
    [`secret: password='${VALUE}'`]: "secret: <redacted>'",
    [`secret: a.password="'${VALUE}`]: 'secret: <redacted>',
    [`Bearer password='${VALUE}'`]: 'Bearer <redacted><redacted>',
    [`token=Authorization:Bearer ${VALUE}`]: 'token=<redacted>',
    [`sk-my-token=${VALUE}`]: '<redacted>=<redacted>',
  };
  for (const [text, shown] of Object.entries(cases)) {
    assert.equal(mask(text), shown, text);
    assert.ok(!mask(shown).includes(VALUE));
    assert.equal(mask(`'${shown}' --tail`).endsWith("' --tail"), true, `the quote behind ${shown} stays`);
  }
});

test('--json hides a secret in the task as well as the text output does', async (t) => {
  const file = writeConfig(t, { command: 'runner {task}', note: `secret: password='${VALUE}'` });
  for (const args of [['plan', `here is the secret: password='${VALUE}'`, '--show-task'], ['budget']]) {
    const { stdout } = await runCli([...args, '--json', '--config', file]);
    assert.ok(stdout.includes('<redacted>') && !stdout.includes(VALUE), stdout);
  }
});

test('renderPlan hides a quoted secret in a decision that was not masked before', () => {
  const pools = [manualPool({ id: 'p', kind: 'credits', balance: 40, unit: 'USD', command: 'runner {task}' })];
  const text = renderPlan(plan({ task: `use password='${VALUE}' now`, pools }), { showTask: true, mask });
  assert.ok(text.split('\n').includes("Run   runner 'use password=<redacted> now'"), text);
});

test('handoff hides a secret with several short lines in the note', async (t) => {
  const { stdout } = await handoff(repo(t), ['key is first-aaa\nsecond-bbb end\nnext line'], { env: { ...gitEnv, MY_SECRET: 'first-aaa\nsecond-bbb' } });
  assert.match(stdout, /\nkey is <redacted> end\nnext line\n/);
});

test('handoff hides a secret in a git error before the error is cut', async (t) => {
  const secret = `deploykey-${'Q7'.repeat(20)}`;
  const spawn = spawnPrinting({ code: 128, stderr: `fatal: ${'x'.repeat(175)} ${secret} end` });
  await assert.rejects(
    readWork({ cwd: tempDir(t), env: gitEnv, spawn, mask: (text) => redactDeep(text, { secrets: [secret], home: '' }) }),
    (error) => /git status failed: fatal: x+ <redacted/.test(error.message) && !error.message.includes('deploykey'),
  );
});

test('pgs_budget hides a secret in a pool url that the url parser would encode', async () => {
  const secret = 'fake{abc}|0123456789';
  const urlOf = async (url) => {
    const config = { probes: {}, thresholds: {}, pools: [{ id: 'p', kind: 'credits', balance: 10, unit: 'USD', url }] };
    const result = await callMcpTool('pgs_budget', {}, { config, deps: sealedDeps(), redactOpts: { secrets: [secret], home: '' } });
    return JSON.parse(result.content[0].text).pools.find(({ id }) => id === 'p').url;
  };
  assert.equal(await urlOf(`https://example.com/${secret}?x=1`), 'https://example.com/<redacted>');
  assert.equal(await urlOf('https://example.com/a b?x=1'), 'https://example.com/a%20b', 'any other url stays encoded');
});
