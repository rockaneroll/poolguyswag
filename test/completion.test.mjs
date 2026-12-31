import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { COMMAND_FLAGS, EXIT } from '../src/args.mjs';
import { COMPLEXITIES, TASK_TYPES } from '../src/model.mjs';
import { SKILL_TARGETS } from '../src/skill.mjs';
import { runCli, tempDir } from './helpers.mjs';

const values = { type: TASK_TYPES, complexity: COMPLEXITIES, install: Object.keys(SKILL_TARGETS) };

for (const shell of ['bash', 'zsh', 'fish']) {
  test(`completion ${shell} covers every command, its flags and fixed choices for both names`, async (t) => {
    const cwd = tempDir(t);
    writeFileSync(join(cwd, 'poolguyswag.config.json'), 'not valid JSON');
    const { code, stdout, stderr } = await runCli(['completion', shell], { cwd, home: cwd });
    assert.equal(code, EXIT.OK, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(readdirSync(cwd), ['poolguyswag.config.json']);
    assert.ok(stdout.endsWith('\n'));
    assert.ok(stdout.includes('pgs poolguyswag') || stdout.includes('-c pgs -c poolguyswag'));
    const lines = stdout.split('\n');
    const commands = lines.find((line) => line.includes(shell === 'fish' ? "'__pgs_command'" : "'') choices="));
    for (const [command, spec] of Object.entries(COMMAND_FLAGS)) {
      assert.ok(commands?.split(/[ ()']+/).includes(command), command);
      for (const flag of Object.keys(spec)) {
        const option = shell === 'fish'
          ? lines.find((line) => line.includes(`'__pgs_command ${command}'`) && line.split(' -l ')[1]?.split(' ')[0] === flag)
          : lines.find((line) => line.trimStart().startsWith(`${command}) choices=`) && line.split(/[ ()]+/).includes(`--${flag}`));
        assert.ok(option, `${command} --${flag}`);
        if (values[flag]) {
          const choices = shell === 'fish' ? option : lines.find((line) => line.includes(`${command}:--${flag})`));
          assert.ok(choices?.includes(values[flag].join(' ')), `${command} --${flag} values`);
        }
      }
    }
    assert.ok(stdout.includes('bash zsh fish'));
  });
}

test('completion rejects a missing, unknown or extra shell without printing a partial script', async () => {
  for (const args of [[], ['pwsh'], ['toString'], ['fish', 'bash']]) {
    const { code, stdout, stderr } = await runCli(['completion', ...args]);
    assert.equal(code, EXIT.USAGE);
    assert.equal(stdout, '');
    assert.match(stderr, /bash.*zsh.*fish/);
  }
});

test('completion is discoverable in general and command help', async () => {
  assert.match((await runCli(['--help'])).stdout, /completion/);
  const help = await runCli(['completion', '--help']);
  assert.equal(help.code, EXIT.OK);
  assert.match(help.stdout, /completion.*bash.*zsh.*fish/);
  assert.equal((await runCli(['help', 'completion'])).stdout, help.stdout);
});
