// Handoff: the summary of unfinished work, read from real throwaway git repositories.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HandoffError, parseStatus, readWork, renderHandoff } from '../src/handoff.mjs';
import { commitTitle, env, git, handoff, repo, shell, write } from './handoff-repo.mjs';
import { runCli, spawnPrinting, tempDir } from './helpers.mjs';

test('handoff prints note, branch, commits, changed files and the diff', async (t) => {
  const cwd = repo(t, { 'a.txt': 'one\n', 'old.txt': 'x\n'.repeat(20), 'gone.txt': 'bye\n' });
  git(cwd, 'switch', '-q', '-c', 'feat/login');
  write(cwd, 'a.txt', 'two\n');
  git(cwd, 'mv', 'old.txt', 'new name.txt');
  rmSync(join(cwd, 'gone.txt'));
  write(cwd, 'draft.txt', 'untracked words\n');
  const { code, stdout, stderr } = await handoff(cwd, ['login works; logout fails']);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /^# Handoff\n/);
  assert.match(stdout, /Its conversation and the files it\nread are not included/);
  assert.match(stdout, /## Note\n\nlogin works; logout fails\n/);
  assert.match(stdout, /\n {4}[0-9a-f]+ first commit\n/);
  assert.match(stdout, /Uncommitted changes \(4\), with paths from the top of the repository:\n\n {4}## feat\/login\n/);
  for (const line of [' M a.txt', 'R  old.txt -> new name.txt', ' D gone.txt', '?? draft.txt']) assert.ok(stdout.includes(`\n    ${line}\n`), line);
  assert.match(stdout, /## Diff\n[\s\S]*\n {4}-one\n {4}\+two\n/);
  assert.doesNotMatch(stdout, /untracked words|bye|not shown here/);
});

test('staged and unstaged changes are told apart, and both are in the diff', async (t) => {
  const cwd = repo(t, { 'a.txt': 'one\n', 'b.txt': 'one\n' });
  write(cwd, 'a.txt', 'staged\n');
  git(cwd, 'add', 'a.txt');
  write(cwd, 'b.txt', 'unstaged\n');
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /\n {4}M {2}a\.txt\n {5}M b\.txt\n/);
  assert.match(stdout, /\+staged[\s\S]*\+unstaged/);
});

test('from a subfolder it still covers the whole repository', async (t) => {
  const cwd = repo(t, { 'a.txt': 'one\n', 'sub/b.txt': 'b\n' });
  write(cwd, 'a.txt', 'two\n');
  write(cwd, 'sub/b.txt', 'bb\n');
  git(cwd, 'config', 'diff.relative', 'true');
  const { stdout } = await handoff(join(cwd, 'sub'));
  assert.match(stdout, /\+two[\s\S]*\+bb/);
  assert.match(stdout, /\n {4} M a\.txt\n {4} M sub\/b\.txt\n/);
  const hint = /`git (diff HEAD -- ':\/<file>')`/.exec(stdout)[1].replaceAll("'", '').replace('<file>', 'sub/b.txt');
  assert.match(git(join(cwd, 'sub'), '-c', 'diff.relative=false', ...hint.split(' ')), /\+bb/, 'the command it advises works from here');
});

test('empty states: nothing changed, no commit yet, no repository, no git', async (t) => {
  const cwd = repo(t);
  const clean = await handoff(cwd);
  assert.match(clean.stdout, /No uncommitted changes\./);
  assert.doesNotMatch(clean.stdout, /## Diff|## Note/);

  const fresh = tempDir(t);
  git(fresh, 'init', '-q', '-b', 'main');
  write(fresh, 'a.txt', 'x\n');
  git(fresh, 'add', '-A');
  const first = await handoff(fresh);
  assert.equal(first.code, 0);
  assert.match(first.stdout, /## No commits yet on main\n {4}A {2}a\.txt\n/);

  assert.doesNotMatch(first.stdout, /git diff HEAD/, 'there is no HEAD to compare with');

  const plain = await handoff(tempDir(t));
  assert.deepEqual([plain.code, plain.stdout], [1, '']);
  assert.match(plain.stderr, /not a git repository/);
  const noGit = await handoff(cwd, [], { env: { ...env, PATH: tempDir(t) } });
  assert.deepEqual([noGit.code, noGit.stdout], [1, '']);
  assert.match(noGit.stderr, /git is not installed/);
});

test('git that hangs is stopped, and its error is shown', async (t) => {
  await assert.rejects(readWork({ cwd: tempDir(t), env, spawn: spawnPrinting({ hang: true }), timeoutMs: 30 }), (error) => error instanceof HandoffError && /timed out/.test(error.message));
  await assert.rejects(readWork({ cwd: tempDir(t), env, spawn: spawnPrinting({ code: 128, stderr: 'fatal: broken\u001b[31m index' }) }), /git status failed: fatal: broken\\x1b\[31m index/);
  await assert.rejects(readWork({ cwd: tempDir(t), env, spawn: spawnPrinting({ code: 1 }) }), /git status failed: exit code 1$/);
  const slowDiff = (command, args, options) => (args.includes('diff') ? spawnPrinting({ hang: true })(command, args) : spawn(command, args, options));
  const cwd = repo(t);
  write(cwd, 'a.txt', 'two\n');
  await assert.rejects(readWork({ cwd, env, spawn: slowDiff, timeoutMs: 3000 }), /git diff failed: .*timed out/);
});

test('after a timeout nothing the command started keeps pgs waiting', () => {
  // Give Git for Windows time to start the shell and both children.
  const timeoutMs = process.platform === 'win32' ? 1000 : 100;
  const script = `import { runCommand } from ${JSON.stringify(new URL('../src/probes/proc.mjs', import.meta.url).href)};
    await runCommand(${JSON.stringify(shell())}, ['-c', 'PATH=/usr/bin:$PATH; sleep 8 & sleep 8'], { env: process.env, timeoutMs: ${timeoutMs} }).catch((error) => console.log(error.message));`;
  const started = Date.now();
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.match(out, /timed out/);
  assert.ok(Date.now() - started < 5000);
});

test('a submodule shows its commit only, and starts nothing', async (t) => {
  const secret = 'plain-words-nobody-masks';
  const lib = repo(t, { '.env': 'old\n', 'f.txt': 'f\n' });
  const cwd = repo(t);
  git(cwd, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'sm');
  git(cwd, 'commit', '-q', '-m', 'add sm');
  git(cwd, 'config', 'diff.submodule', 'diff');
  const sm = join(cwd, 'sm');
  write(sm, 'f.txt', 'dirty\n');
  const dirty = (await handoff(cwd)).stdout;
  assert.match(dirty, /Not part of it: changes inside submodules, stashes[\s\S]*No uncommitted changes\./);
  write(sm, '.env', `${secret}\n`);
  git(sm, 'commit', '-q', '-a', '-m', 'move');
  git(sm, 'config', 'diff.external', `touch "${join(cwd, 'ran')}"`);
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /\+Subproject commit/);
  assert.doesNotMatch(stdout, new RegExp(secret));
  assert.equal(existsSync(join(cwd, 'ran')), false);
});

test('changed files without a diff are named', async (t) => {
  const cwd = repo(t, { 'a.txt': 'one\n', 'b.txt': 'one\n', 'c[1].txt': 'one\n' });
  git(cwd, 'switch', '-q', '-c', 'other');
  write(cwd, 'a.txt', 'theirs\n');
  write(cwd, 'both.txt', 'theirs\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-a', '-m', 'theirs');
  git(cwd, 'switch', '-q', 'main');
  write(cwd, 'a.txt', 'ours\n');
  write(cwd, 'both.txt', 'ours\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-a', '-m', 'ours');
  assert.throws(() => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', 'merge', 'other'], { cwd, env, stdio: 'ignore' }));
  write(cwd, 'b.txt', 'two\n');
  git(cwd, 'add', 'b.txt');
  write(cwd, 'b.txt', 'one\n');
  write(cwd, 'c[1].txt', 'odd name\n');
  const { stdout } = await handoff(cwd);
  for (const line of ['UU a.txt', 'AA both.txt', 'MM b.txt']) assert.ok(stdout.includes(`\n    ${line}\n`), line);
  const missing = /their diff is not shown here:\n\n([\s\S]*?)\n\n/.exec(stdout)[1];
  assert.deepEqual(missing.split('\n').map((line) => line.trim()).sort(), ['a.txt', 'b.txt', 'both.txt']);
  assert.match(stdout, /\+odd name/);
});

test('files past the limit are named, and many short lines count in full', async (t) => {
  const names = Array.from({ length: 70 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`);
  const cwd = repo(t, Object.fromEntries(names.map((name) => [name, 'x\n'])));
  for (const name of names) write(cwd, name, 'y\n'.repeat(2000));
  const { stdout } = await handoff(cwd);
  assert.ok(stdout.length < 24_000, `${stdout.length} characters`);
  const shown = stdout.match(/diff --git/g).length;
  const missing = stdout.slice(stdout.indexOf('not shown here:'));
  assert.ok(shown >= 1 && missing.includes(`\n    ${names[shown]}\n`) && !missing.includes(names[shown - 1]));
  assert.match(missing, new RegExp(`\\[${70 - shown - 50} more\\]`));
});

test('changed line ends are visible', async (t) => {
  const cwd = repo(t, { 'a.txt': 'same\r\n', 'b.txt': 'one\r\n', 'c.txt': 'title\r\nkeep\r\nold\r\n', 'u.txt': 'u\n', 'w.txt': 'w\r\n' });
  write(cwd, 'u.txt', 'u\nnew\r\n');
  write(cwd, 'w.txt', 'w\r\nnew\n');
  write(cwd, 'c.txt', 'title\nkeep\r\nnew\r\n');
  write(cwd, 'a.txt', 'same\n');
  write(cwd, 'b.txt', 'two\r\n');
  const { stdout } = await handoff(cwd);
  assert.ok(stdout.includes('    -same\\r\n    +same\n'));
  assert.equal(stdout.match(/\[every line shown ends in CR LF\]/g).length, 1);
  assert.ok(stdout.includes('     u\n    +new\\r\n') && stdout.includes('     w\\r\n    +new\n'), 'added lines with other ends than the rest');
  assert.ok(stdout.includes('    -one\n    +two\n'));
  assert.ok(stdout.includes('    -title\\r\n    +title\n     keep\\r\n    -old\\r\n    +new\\r\n'));
});

test('a file git may not read does not hide the others', { skip: process.getuid?.() === 0 }, async (t) => {
  const cwd = repo(t, { 'a.txt': 'one\n', 'b.txt': 'one\n' });
  write(cwd, 'a.txt', 'two\n');
  write(cwd, 'b.txt', 'other\n');
  // Windows chmod cannot revoke read access. Simulate only the refused diff.
  const windows = process.platform === 'win32';
  if (!windows) chmodSync(join(cwd, 'b.txt'), 0o000);
  const denyRead = (command, args, options) => args.includes('diff') && args.at(-1) === ':(top,literal)b.txt'
    ? spawnPrinting({ code: 1, stderr: 'b.txt: Permission denied' })(command, args, options)
    : spawn(command, args, options);
  const stdout = windows ? renderHandoff(await readWork({ cwd, env, spawn: denyRead })) : (await handoff(cwd)).stdout;
  assert.match(stdout, /\+two[\s\S]*not shown here:\n\n {4}b\.txt\n\nOne reason:\n\n {4}git diff failed: .*Permission denied/);
});

test('a status too long to read in full says so', async (t) => {
  const spawn = (command, args) => spawnPrinting({ stdout: args.includes('status') ? `## main\0${' M some/long/file/name.txt\0'.repeat(45_000)}` : '' })(command, args);
  const text = renderHandoff(await readWork({ cwd: tempDir(t), env, spawn, withDiff: false }));
  assert.match(text, /Uncommitted changes \(45000 or more\)/);
  assert.match(text, /Only the first 50 are listed/);
});

test('a rename is told as one although the git settings say no; a note cannot control the terminal', async (t) => {
  const cwd = repo(t);
  git(cwd, 'config', 'status.renames', 'false');
  git(cwd, 'mv', 'a.txt', 'b.txt');
  const { stdout } = await handoff(cwd, ['done\u001b[2J']);
  assert.match(stdout, /R {2}a\.txt -> b\.txt/);
  assert.ok(stdout.includes('done\\x1b[2J'));
});

test('untracked files are listed although the git settings hide them', async (t) => {
  const cwd = repo(t);
  git(cwd, 'config', 'status.showUntrackedFiles', 'no');
  write(cwd, 'new.txt', '');
  assert.match((await handoff(cwd)).stdout, /\?\? new\.txt/);
});

test('a long diff is shortened, and one long file does not hide the others', async (t) => {
  const cwd = repo(t, { 'a-lock.txt': 'x\n', 'b.min.js': 'x\n', 'mid.txt': 'x\n', 'z.txt': 'x\n' });
  write(cwd, 'a-lock.txt', 'long line of text\n'.repeat(100_000));
  write(cwd, 'b.min.js', 'm;'.repeat(750_000));
  write(cwd, 'mid.txt', 'short line\n'.repeat(1000));
  write(cwd, 'z.txt', `last file\n${'y y'.repeat(300)}\n`);
  for (let i = 0; i < 60; i += 1) write(cwd, `n${i}.txt`, '');
  const { stdout } = await handoff(cwd);
  assert.ok(stdout.length < 26_000, `${stdout.length} characters`);
  assert.match(stdout, /Shortened: run `git diff HEAD -- ':\/<file>'` for all of a file\./);
  assert.equal(stdout.match(/rest of this file's diff left out/g).length, 3);
  assert.match(stdout, /line of \d+ characters left out/);
  assert.match(stdout, /\+last file\n {4}\+[y ]+ \[line cut\]/);
  assert.match(stdout, /Uncommitted changes \(64\)/);
  assert.match(stdout, /Only the first 50 are listed/);
});

test('many changed files, long names and long titles stay within the limit, and quick', async (t) => {
  const names = Array.from({ length: 60 }, (_, i) => `${'d'.repeat(150)}/${'n'.repeat(150)}${i}.txt`);
  const cwd = repo(t, Object.fromEntries(names.map((name) => [name, 'x\n'])));
  for (const name of names) write(cwd, name, `${'word '.repeat(200)}\n`);
  for (let i = 0; i < 7; i += 1) commitTitle(cwd, `title ${i} ${i === 6 ? 'w'.repeat(100_000) : 'word '.repeat(300)}`);
  const started = Date.now();
  const { stdout } = await handoff(cwd);
  assert.ok(Date.now() - started < 5000);
  assert.ok(stdout.length < 45_000, `${stdout.length} characters`);
  assert.deepEqual([...stdout.matchAll(/ title (\d)/g)].map((match) => match[1]), ['5', '4', '3', '2']);
  assert.match(stdout, /\[100\d+ characters, left out\]/);
});

test('it starts no program named in the repository config, and changes nothing', async (t) => {
  const cwd = repo(t, { 'a.txt': 'one\n', '.gitattributes': '* diff=evil\n' });
  const trap = `touch "${join(cwd, 'ran')}"; cat`;
  for (const key of ['core.fsmonitor', 'core.pager', 'diff.external', 'diff.evil.command', 'diff.evil.textconv']) git(cwd, 'config', key, trap);
  const hooks = join(cwd, 'hooks');
  write(cwd, 'hooks/post-index-change', `#!/bin/sh\n${trap} </dev/null\n`);
  chmodSync(join(hooks, 'post-index-change'), 0o755);
  git(cwd, 'config', 'core.hooksPath', hooks);
  write(cwd, 'a.txt', 'two\n');
  utimesSync(join(cwd, '.gitattributes'), 1, 1); // same content, other time: git would refresh its index
  const index = () => [readFileSync(join(cwd, '.git', 'index')).toString('hex'), statSync(join(cwd, '.git', 'index')).mtimeMs];
  const before = index();
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /\+two/);
  assert.throws(() => statSync(join(cwd, 'ran')), { code: 'ENOENT' });
  assert.deepEqual(index(), before);
});

test('parseStatus: renames, spaces and conflicts', () => {
  const { branch, files } = parseStatus('## main...origin/main [ahead 1]\0R  new name\0old name\0UU both.txt\0 M a b\0');
  assert.equal(branch, 'main...origin/main [ahead 1]');
  assert.deepEqual(files, [{ code: 'R ', path: 'new name', from: 'old name' }, { code: 'UU', path: 'both.txt' }, { code: ' M', path: 'a b' }]);
});

test('when git cannot read the history it says so, and exec runs nothing', async (t) => {
  const home = tempDir(t);
  const cwd = repo(t);
  write(cwd, 'a.txt', 'two\n');
  git(cwd, 'config', 'log.date', 'bogus');
  const printed = await handoff(cwd);
  assert.deepEqual([printed.code, printed.stdout], [1, '']);
  assert.match(printed.stderr, /git log failed/);
  const run = await execIn(cwd, ['exec', 'finish it', '--handoff', '--yes'], home);
  assert.deepEqual([run.code, run.calls.length], [1, 0]);
});

/** exec against one configured credits pool, so that only the fake spawn runs. */
function execIn(cwd, argv, home) {
  const config = join(home, 'c.json');
  writeFileSync(config, JSON.stringify({ pools: [{ id: 'mine', provider: 'manual', balance: 50, unit: 'USD', canRun: ['code'], command: 'my-agent {task}' }], probes: Object.fromEntries(['claude', 'codex', 'deepseek', 'openrouter', 'copilot', 'gemini', 'cursor'].map((name) => [name, false])) }));
  const spawn = spawnPrinting({ code: 0 });
  return runCli([...argv, '--config', config], { cwd, home, env, spawn }).then((result) => ({ ...result, calls: spawn.calls }));
}

test('exec --handoff adds the summary to the task, without the diff; without the flag nothing is added', async (t) => {
  const home = tempDir(t);
  const cwd = repo(t);
  write(cwd, 'a.txt', 'two\n');
  write(cwd, ['person', 'example.org.txt'].join('\u0040'), 'x');
  const plain = await execIn(cwd, ['exec', 'finish it', '--yes'], home);
  assert.equal(plain.calls[0].args[0], 'finish it');
  const { code, calls, stdout } = await execIn(cwd, ['exec', 'finish it', '--handoff', '--yes'], home);
  assert.equal(code, 0);
  const task = calls[0].args[0];
  assert.match(task, /^finish it\n\n# Handoff\n/);
  assert.match(task, /\n {5}M a\.txt\n[\s\S]*`git diff HEAD -- ':\/<file>'` for what changed/);
  assert.doesNotMatch(task, /## Diff|\+two/);
  assert.match(task, /<redacted-email>/);
  assert.doesNotMatch(stdout, /# Handoff/, 'the task text is not echoed');
  assert.match((await execIn(cwd, ['plan', 'finish it', '--handoff', '--show-task'], home)).stdout, /# Handoff/);
});

test('exec --handoff outside a repository runs nothing', async (t) => {
  const home = tempDir(t);
  const { code, calls, stderr } = await execIn(tempDir(t), ['exec', 'finish it', '--handoff', '--yes'], home);
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(stderr, /not a git repository/);
});
