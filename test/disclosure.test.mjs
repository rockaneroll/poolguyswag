import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeKey, runCli, spawnPrinting, tempDir } from './helpers.mjs';
import { STATUSES } from '../src/model.mjs';

const ZRUN = 'z'.repeat(24);
const BEARER_TASK = 'Bearer token: ' + ZRUN;
const ADJ = 'abcdefgh' + 'ijklmnop';

const run = async (argv, io = {}) => {
  const r = await runCli(argv, io);
  return { ...r, all: `${r.stdout}${r.stderr}` };
};

const writeConfig = (t, command) => {
  const file = join(tempDir(t), 'cfg.json');
  writeFileSync(file, JSON.stringify({
    probes: { claude: false, codex: false, deepseek: false },
    pools: [{ id: 'p', balance: 40, kind: 'credits', unit: 'USD', command }],
  }));
  return file;
};

const writeRaw = (t, text) => {
  const file = join(tempDir(t), 'cfg.json');
  writeFileSync(file, text);
  return file;
};

test('task text is not echoed by default', async () => {
  const tasks = [
    BEARER_TASK,
    'api_key="two words here"',
    "api_key='abcdefghijk'",
    'token: abcdefgh',
    'password="abcdefgh,ijklmnop"',
  ];
  const fragments = [ZRUN, 'two words here', 'abcdefghijk', 'abcdefgh', 'ijklmnop'];
  for (const task of tasks) {
    for (const cmd of ['plan', 'exec']) {
      for (const flag of ['--no-color', '--json']) {
        const r = await run([cmd, task, '--demo', flag]);
        for (const f of fragments) {
          assert.ok(!r.all.includes(f), `${cmd} ${flag} leaked "${f}"`);
        }
      }
    }
  }
  const text = await run(['plan', BEARER_TASK, '--demo', '--no-color']);
  assert.match(text.stdout, /Task {2}38 chars \(text not shown/);
  assert.match(text.stdout, /Run {3}claude \(arguments not shown/);
  const json = JSON.parse((await run(['plan', BEARER_TASK, '--demo', '--json'])).stdout);
  for (const key of ['task', 'command', 'argv']) assert.ok(!(key in json), key);
  assert.equal(json.commandName, 'claude');
  assert.equal(json.taskLength, BEARER_TASK.length);
  assert.ok(STATUSES.includes(json.chosen.status));
});

test('an env value equal to a status name does not change the status', async () => {
  const r = await run(['plan', 'x', '--demo', '--json'], { env: { MY_TOKEN: 'EXPIRING' } });
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.stdout).chosen.status, 'EXPIRING');
});

test('--show-task restores task and command, masked', async () => {
  const text = await run(['plan', 'do the thing', '--demo', '--no-color', '--show-task']);
  assert.ok(text.stdout.includes('Task  do the thing'));
  assert.match(text.stdout, /^Run {3}claude -p 'do the thing'$/m);
  const r = await run(['plan', 'do the thing', '--demo', '--json', '--show-task']);
  const json = JSON.parse(r.stdout);
  assert.ok('task' in json);
  assert.ok('command' in json);
  assert.deepEqual(json.argv, ['claude', '-p', 'do the thing']);
  const key = fakeKey('k');
  const email = ['bob', 'example.com'].join('@');
  const masked = await run(['plan', `mail ${email} key ${key}`, '--demo', '--json', '--show-task']);
  assert.ok(!masked.all.includes(email));
  assert.ok(!masked.all.includes(key));
});

test('--show-task masks a secret with a single quote in it, or in single quotes, in the command line too', async (t) => {
  const quoted = `ab'${ADJ}`;
  const file = writeConfig(t, 'runner --go {task}');
  const cases = [
    [`it's ${quoted} now`, { MY_SECRET: quoted }, `it's <redacted> now`],
    [`use password='${ADJ}' now`, {}, `use password='<redacted>' now`],
    [`say "it's" api_key: '${ADJ}'`, {}, `say "it's" api_key: '<redacted>'`],
    [quoted, { MY_SECRET: quoted }, '<redacted>'],
  ];
  for (const [task, env, shown] of cases) {
    const line = `runner --go '${shown.replaceAll("'", "'\\''")}'`;
    const flags = ['--show-task', '--config', file];
    const plain = await run(['plan', task, ...flags], { env });
    assert.ok(plain.stdout.split('\n').includes(`Run   ${line}`), plain.stdout);
    const json = await run(['plan', task, '--json', ...flags], { env });
    const view = JSON.parse(json.stdout);
    assert.deepEqual([view.task, view.command, view.argv], [shown, line, ['runner', '--go', shown]]);
    const spawn = spawnPrinting({ code: 0 });
    const real = await run(['exec', task, '--yes', ...flags], { env, spawn });
    assert.deepEqual(spawn.calls[0].args, ['--go', task], 'the command itself gets the real task');
    assert.ok(real.all.split('\n').includes(`running: ${line}`), real.all);
    for (const r of [plain, json, real]) assert.ok(!r.all.includes(ADJ), `${task}: ${r.all}`);
  }
});

test('command templates are hidden in plan and budget output', async (t) => {
  const file = writeConfig(t, `runner Bearer ${ADJ} {task}`);
  const plan = await run(['plan', 'hello', '--json', '--config', file]);
  assert.ok(!plan.stdout.includes(ADJ));
  assert.equal(JSON.parse(plan.stdout).commandName, 'runner');
  const budget = await run(['budget', '--json', '--config', file]);
  assert.ok(!budget.stdout.includes(ADJ));
  assert.match(budget.stdout, /"commandName":\s*"runner"/);
  assert.ok(!budget.stdout.includes('"command"'));
  const shown = await run(['budget', '--json', '--show-task', '--config', file]);
  assert.ok(shown.stdout.includes('"command"'));
});

test('exec passes the real task to the child but never prints it', async (t) => {
  const file = writeConfig(t, 'runner --go {task}');
  const key = fakeKey('t');
  const task = 'token: ' + key;
  const spawn = spawnPrinting({ code: 0 });
  const r = await run(['exec', task, '--yes', '--config', file], { spawn });
  assert.deepEqual(spawn.calls[0].args, ['--go', task]);
  assert.ok(!r.all.includes(key));
  assert.ok(r.all.includes(`running: runner (task: ${task.length} chars)`));
  const spawn2 = spawnPrinting({ code: 0 });
  const r2 = await run(['exec', task, '--yes', '--show-task', '--config', file], { spawn: spawn2 });
  assert.deepEqual(spawn2.calls[0].args, ['--go', task]);
  assert.ok(!r2.all.includes(key));
  assert.ok(r2.all.includes('running: runner --go'));
});

test('spawn errors show only the command basename and error code', async (t) => {
  const file = writeConfig(t, '/opt/tools/runner --go {task}');
  const fail = (code) => spawnPrinting({
    error: Object.assign(new Error('bad arg CANARY9876'), { code }),
  });
  const r = await run(['exec', 'hello', '--yes', '--config', file], { spawn: fail('EINVAL') });
  assert.ok(r.all.includes('cannot start "runner": error code EINVAL'));
  assert.ok(!r.all.includes('CANARY9876'));
  assert.ok(!r.all.includes('/opt/tools'));
  const r2 = await run(['exec', 'hello', '--yes', '--config', file], { spawn: fail('ENOENT') });
  assert.ok(r2.all.includes('cannot start "runner": command not found on PATH'));
});

test('error messages do not echo user-supplied values', async (t) => {
  const pool = await run(['plan', 'x', '--demo', '--pool', BEARER_TASK]);
  assert.equal(pool.code, 2);
  assert.ok(!pool.all.includes(ZRUN));
  assert.ok(pool.all.includes('(value not shown)'));

  const absent = async (argv, marker) => {
    const r = await run(argv);
    assert.ok(!r.all.includes(marker), `leaked ${marker}: ${argv[0]}`);
    return r;
  };
  await absent(['plan', '--demo', '--private notes CANARY9876'], 'CANARY9876');
  await absent(['plan', '--TaskMarker'], 'TaskMarker');
  await absent(['plan', 'x', '--demo', '--expect=CANARY9876'], 'CANARY9876');
  await absent(['skill', '--install=TaskMarker two words'], 'TaskMarker');
  const missing = await absent(['plan', 'x', '--demo', '--config=TaskMarker two words'], 'TaskMarker');
  assert.ok(missing.all.includes('(path not shown)'));

  const badJson = writeRaw(t, '{"commands":{"codex":x CANARY7 {task}}}');
  await absent(['plan', 'x', '--config', badJson], 'CANARY7');
  const badShape = writeRaw(t, '{"commands": "runner ArgMarker {task}"}');
  const shape = await absent(['plan', 'x', '--config', badShape], 'ArgMarker');
  assert.ok(shape.all.includes('expected an object'));

  const typo = await run(['budget', '--demo', '--jsno']);
  assert.ok(typo.all.includes('did you mean'));
  const cmd = await run(['budgt']);
  assert.ok(cmd.all.includes('unknown command'));
});
