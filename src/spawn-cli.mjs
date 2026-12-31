/** Launch npm's Windows entry point directly. Never interpret batch text or task arguments. */
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

export function* pathCandidates(name, env, platform) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const extensions = platform === 'win32' ? String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of dirs) {
    for (const extension of extensions) yield join(dir, name + extension);
  }
}

// A native npm shim has no Node selector. Require the complete npm header
// and one relative executable with no extra commands or arguments.
const nativeHeader = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b',
  ':start', 'SETLOCAL', 'CALL :find_dp0', '',
].join('\n');

export function npmTarget(shim) {
  if (statSync(shim).size > 16 * 1024) return null;
  const text = readFileSync(shim, 'utf8').trimEnd().replaceAll('\r\n', '\n');
  const native = text.startsWith(nativeHeader) && text.slice(nativeHeader.length).startsWith('"%dp0%');
  let match;
  if (native) {
    match = /^"%dp0%\\([^"%:\r\n]+\.exe)"[ \t]+%\*$/i.exec(text.slice(nativeHeader.length));
  } else {
    if (!/^[ \t]*SET "_prog=node"$/im.test(text)) return null;
    match = /& "%_prog%"[ \t]+"%dp0%\\([^"%:\r\n]+)" %\*$/i.exec(text);
  }
  if (!match || /^[\\/]/.test(match[1])) return null;
  const target = resolve(dirname(shim), ...match[1].split('\\'));
  return statSync(target, { throwIfNoEntry: false })?.isFile() ? { target, native } : null;
}

export function spawnCli(command, args, options) {
  if (process.platform === 'win32' && !/[\\/:]/.test(command)) {
    const { env = process.env, cwd = process.cwd() } = options;
    for (const candidate of pathCandidates(command, env, 'win32')) {
      const file = resolve(cwd, candidate);
      try {
        if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      } catch {
        continue; // As in which(), skip inaccessible PATH entries.
      }
      if (/\.cmd$/i.test(file)) {
        const entry = npmTarget(file);
        if (entry?.native) return spawn(entry.target, args, { ...options, shell: false });
        if (entry) return spawn(process.execPath, [entry.target, ...args], { ...options, shell: false });
      }
      break; // A native binary or an unsupported wrapper takes precedence.
    }
  }
  return spawn(command, args, options);
}
