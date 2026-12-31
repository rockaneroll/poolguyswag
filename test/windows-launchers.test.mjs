import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute } from '../src/exec.mjs';
import { readCodexRateLimits } from '../src/probes/codex.mjs';
import { runCommand, which } from '../src/probes/proc.mjs';
import { npmTarget } from '../src/spawn-cli.mjs';
import { tempDir } from './helpers.mjs';

const windows = { skip: process.platform !== 'win32' };
const task = 'two "quotes" %PATH% & | ^\nsecond line\\';

// Only our temporary stand-ins are on PATH. The shim has no Node on PATH
// to fall back to if anything tries to run it through a command shell.
function install(t, name, source) {
  const dir = join(tempDir(t), 'npm bin');
  mkdirSync(join(dir, 'node_modules', name), { recursive: true });
  writeFileSync(join(dir, 'node_modules', name, 'cli.cjs'), source);
  writeFileSync(join(dir, name + '.cmd'), [
    '@ECHO off', 'SET dp0=%~dp0', '  SET "_prog=node"',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\' + name + '\\cli.cjs" %*',
    '',
  ].join('\r\n'));
  return { PATH: dir, PATHEXT: '.EXE;.CMD', SystemRoot: process.env.SystemRoot };
}

test('only static npm Node shims with an existing target qualify', (t) => {
  const env = install(t, 'example', '');
  const shim = join(env.PATH, 'example.cmd');
  const original = readFileSync(shim, 'utf8');
  assert.deepEqual(npmTarget(shim), { target: join(env.PATH, 'node_modules', 'example', 'cli.cjs'), native: false });
  for (const invalid of [
    original.replace('_prog=node', '_prog=python'),
    original.replace('cli.cjs', 'missing.js'),
    original.replace('node_modules', '%OTHER%'),
    original.replace(' %*', ' --extra %*'),
    original + 'echo hello',
  ]) {
    writeFileSync(shim, invalid);
    assert.equal(npmTarget(shim), null);
  }
});

test('a static native npm shim launches the executable directly with the original arguments', windows, async (t) => {
  const env = install(t, 'example', '');
  const shim = join(env.PATH, 'example.cmd');
  const exe = join(env.PATH, 'node_modules', 'example', 'example.exe');
  copyFileSync(process.execPath, exe);
  const launcher = [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b',
    ':start', 'SETLOCAL', 'CALL :find_dp0',
    '"%dp0%\\node_modules\\example\\example.exe"   %*', '',
  ].join('\r\n');
  writeFileSync(shim, launcher);
  assert.deepEqual(npmTarget(shim), { target: exe, native: true });
  const result = await runCommand('example', ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', task], { env });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), [task]);
  for (const invalid of [
    launcher.replace('node_modules', '%OTHER%'),
    launcher.replace('example.exe', 'missing.exe'),
    launcher.replace('   %*', ' --extra %*'),
    launcher.replace('SETLOCAL', 'echo other'),
  ]) {
    writeFileSync(shim, invalid);
    assert.equal(npmTarget(shim), null);
  }
});

test('quota command finds a Windows npm shim and keeps its arguments', windows, async (t) => {
  const env = install(t, 'example', 'console.log(JSON.stringify(process.argv.slice(2)))');
  assert.match(await which('example', { env }), /example\.cmd$/i);
  const result = await runCommand('example', ['usage', task], { env });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), ['usage', task]);
});

test('exec prepares the subscription environment before resolving the npm shim', windows, async (t) => {
  const env = install(t, 'claude', [
    "const seen = { args: process.argv.slice(2), hasKey: 'ANTHROPIC_API_KEY' in process.env };",
    "require('node:fs').writeFileSync(process.env.RECORD, JSON.stringify(seen));",
  ].join('\n'));
  env.RECORD = join(env.PATH, 'received.json');
  env.ANTHROPIC_API_KEY = 'synthetic';
  const pool = { id: 'local', kind: 'subscription', provider: 'claude' };
  const decision = { chosen: { poolId: pool.id }, task, argv: ['claude', '-p', task] };
  const result = await execute(decision, { pools: [pool], yes: true, env });
  assert.equal(result.exitCode, 0, result.problem);
  assert.deepEqual(JSON.parse(readFileSync(env.RECORD, 'utf8')), { args: ['-p', task], hasKey: false });
  assert.equal(env.ANTHROPIC_API_KEY, 'synthetic');
});

test('Codex can talk to a stand-in npm app-server over its pipes', windows, async (t) => {
  const env = install(t, 'codex', [
    "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
    '  const { id, method } = JSON.parse(line);',
    "  if (id) console.log(JSON.stringify({ id, result: { method, arg: process.argv[2] } }));",
    '});',
  ].join('\n'));
  const result = await readCodexRateLimits({ env });
  assert.equal(result.method, 'account/rateLimits/read');
  assert.equal(result.arg, 'app-server');
});
