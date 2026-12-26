/**
 * Process helpers for probes: PATH lookup without spawning anything, a
 * promise timeout, and a bounded "run a command and collect its output".
 * `spawn` is always injectable so tests never start a real CLI.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

/** Output beyond this is dropped. */
export const MAX_OUTPUT_CHARS = 1024 * 1024;

export class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
  }
}

const seconds = (ms) => `${Math.round(ms / 100) / 10}s`;

/**
 * Find an executable on PATH by checking each entry on disk. No process is
 * spawned (so no `--version` side effects).
 * @returns {Promise<string|null>} Full path, or null when not installed.
 */
export async function which(name, { env = process.env, platform = process.platform } = {}) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const extensions = platform === 'win32' ? String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = join(dir, name + extension);
      try {
        await access(candidate, constants.X_OK);
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {
        // not here; keep looking
      }
    }
  }
  return null;
}

/** Reject with a TimeoutError if `promise` has not settled after `ms`. */
export function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${seconds(ms)}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Stop a child process. `hard` sends SIGKILL right away; otherwise SIGTERM
 * first and SIGKILL shortly after if it is still alive.
 */
export function stopChild(child, hard = false) {
  try {
    child.stdin?.end?.();
  } catch {
    // stdin already closed
  }
  try {
    child.kill?.(hard ? 'SIGKILL' : 'SIGTERM');
  } catch {
    // already gone
  }
  if (hard) return;
  const timer = setTimeout(() => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }, 1000);
  timer.unref?.();
}

/** Call `onLine` for every complete line a stream emits. */
export function onLines(stream, onLine) {
  let buffer = '';
  stream?.setEncoding?.('utf8');
  stream?.on('data', (chunk) => {
    buffer += String(chunk);
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onLine(line);
    }
  });
  stream?.on('end', () => {
    const line = buffer.trim();
    buffer = '';
    if (line) onLine(line);
  });
}

/**
 * Run a command to completion and collect its output. stdin is closed, output
 * is capped, and the child is killed hard when the timeout fires.
 * @param {string} command
 * @param {string[]} args
 * @param {{ spawn?: Function, cwd?: string, env?: Record<string, string|undefined>, timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number|null, signal: string|null, stdout: string, stderr: string }>}
 */
export function runCommand(command, args, { spawn = nodeSpawn, cwd, env, timeoutMs = 15_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { ...(cwd ? { cwd } : {}), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      stopChild(child, true);
      settle(reject, Object.assign(new Error(`${command} aborted`), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      stopChild(child, true);
      // A program the child started may still hold these pipes open, and with them this process.
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      child.unref?.();
      settle(reject, new TimeoutError(`${command} timed out after ${seconds(timeoutMs)}`));
    }, timeoutMs);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.setEncoding?.('utf8');
    child.stderr?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += String(chunk);
    });
    child.on('error', (error) => settle(reject, error));
    child.on('close', (code, signal) => settle(resolve, { code, signal, stdout, stderr }));
  });
}
