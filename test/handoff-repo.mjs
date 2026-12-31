// Throwaway git repositories for the handoff tests.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli, tempDir } from './helpers.mjs';

export const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: '/' };
const runGit = (cwd, args, input) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8', input });
export const git = (cwd, ...args) => runGit(cwd, args);
export const commitTitle = (cwd, title) => runGit(cwd, ['commit', '-q', '--allow-empty', '-F', '-'], title);

// Git for Windows ships sh, but its directory need not be on PATH.
export const shell = () => process.platform === 'win32'
  ? join(git(process.cwd(), '--exec-path').trim(), '../../../usr/bin/sh.exe')
  : '/bin/sh';

/** A repository with one commit of `files`. */
export function repo(t, files = { 'a.txt': 'one\n' }) {
  const cwd = tempDir(t);
  git(cwd, 'init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) write(cwd, name, text);
  git(cwd, '-c', 'core.longpaths=true', 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'first commit');
  return cwd;
}
export function write(cwd, name, text) {
  mkdirSync(join(cwd, name, '..'), { recursive: true });
  writeFileSync(join(cwd, name), text);
}
export const handoff = (cwd, args = [], io = {}) => runCli(['handoff', ...args], { cwd, home: cwd, env, ...io });
