/**
 * Shared test helpers. Everything here is hermetic: fake child processes,
 * fake fetch, a pinned clock and throw-away directories. No test may reach
 * the network or start a real claude/codex CLI, so the defaults below throw
 * as soon as anything tries.
 *
 * (The test runner also loads this file as a test file; it defines no tests.)
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const BIN = join(ROOT, 'bin', 'poolguyswag.mjs');

// Git for Windows can check tracked text out with CRLF. Keep process output and generated files untouched.
export const readRepoText = (name) => readFileSync(join(ROOT, name), 'utf8').replaceAll('\r\n', '\n');

/** The pinned clock every test uses (same instant as the fixtures). */
export const NOW = '2026-12-13T15:00:00Z';
export const NOW_MS = Date.parse(NOW);
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** ISO instant `offsetMs` after NOW. */
export const at = (offsetMs) => new Date(NOW_MS + offsetMs).toISOString();

export const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

/** A key-shaped value assembled at runtime, so no key-like string is ever stored in the repo. */
export const fakeKey = (tag = 'unit') => ['sk', tag, 'test'.repeat(8)].join('-');

/** A directory that never exists: keeps config lookups away from the real cwd and home. */
export const NOWHERE = join(tmpdir(), 'pgs-test-no-such-dir');

/** Temp directory removed when the test `t` ends. */
export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pgs-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const forbidden = (what) => () => {
  throw new Error(`a test tried to ${what}`);
};

/** Probe dependencies with nothing installed, no network and an empty environment. */
export const sealedDeps = (overrides = {}) => ({
  which: () => null,
  spawn: forbidden('spawn a process'),
  fetch: forbidden('use the network'),
  env: {},
  now: () => new Date(NOW),
  trackPace: (pools) => pools, // reads and writes the cache folder unless a test asks for it
  ...overrides,
});

/** Minimal stand-in for a ChildProcess. `signals` records every kill(). */
export function fakeChild() {
  const child = new EventEmitter();
  Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, signalCode: null, signals: [] });
  child.kill = (signal = 'SIGTERM') => {
    child.signals.push(signal);
    if (child.exitCode === null && child.signalCode === null) {
      child.signalCode = signal;
      setImmediate(() => child.emit('close', null, signal));
    }
    return true;
  };
  return child;
}

/**
 * spawn() stand-in for a command that prints and exits. `hang: true` never
 * exits (for timeouts). Every call is recorded in `spawn.calls`.
 */
export function spawnPrinting({ stdout = '', stderr = '', code = 0, signal = null, error, hang = false } = {}) {
  const spawn = (command, args, options) => {
    const child = fakeChild();
    spawn.calls.push({ command, args, options, child });
    if (hang) return child;
    setImmediate(() => {
      if (error) return child.emit('error', error);
      if (stdout) child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.exitCode = signal ? null : code;
      return child.emit('close', signal ? null : code, signal);
    });
    return child;
  };
  spawn.calls = [];
  return spawn;
}

/**
 * spawn() stand-in for `codex app-server`: answers each JSON-RPC request with
 * `replies[id]`, after any `noise` lines. Requests are recorded in `spawn.sent`.
 */
export function spawnCodexServer(replies = {}, { noise = [] } = {}) {
  const spawn = (command, args, options) => {
    const child = fakeChild();
    spawn.calls.push({ command, args, options, child });
    child.stdin = {
      on() {},
      end() {},
      write(text) {
        const message = JSON.parse(text);
        spawn.sent.push(message);
        const reply = replies[message.id];
        if (reply) setImmediate(() => child.stdout.emit('data', `${[...noise, JSON.stringify(reply)].join('\n')}\n`));
      },
    };
    return child;
  };
  spawn.calls = [];
  spawn.sent = [];
  return spawn;
}

/** fetch() stand-in that records its calls and answers with a JSON body. */
export function fakeFetch(body, { status = 200, reject } = {}) {
  const fetch = async (url, init) => {
    fetch.calls.push({ url, init });
    if (reject) throw reject;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  fetch.calls = [];
  return fetch;
}

/**
 * Run the CLI in-process with captured output. Probes are sealed unless
 * `io.deps` overrides them; cwd and home point nowhere unless given.
 */
export async function runCli(argv, { tty = false, deps, ...io } = {}) {
  const sink = (isTTY) => ({ text: '', isTTY, write(chunk) { this.text += chunk; return true; } });
  const stdout = sink(tty);
  const stderr = sink(false);
  const code = await main(argv, {
    env: {}, now: NOW, cwd: NOWHERE, home: NOWHERE, spawn: forbidden('execute a command'),
    ...io, deps: sealedDeps(deps), stdout, stderr,
  });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

// --- pool builders ---------------------------------------------------------

const TEXT_TASKS = ['code', 'review', 'research', 'bulk'];

export function pool(id, fields = {}) {
  return { id, label: id, provider: 'manual', kind: 'subscription', source: 'live', checkedAt: NOW, probe: { ok: true }, meters: [], canRun: [...TEXT_TASKS], ...fields };
}

/** A window meter; `resetsIn` (ms after NOW) is optional. */
export const meter = (id, window, usedPercent, resetsIn) => ({ id, window, usedPercent, ...(resetsIn === undefined ? {} : { resetsAt: at(resetsIn) }) });

export const claudePlan = (fiveHour = 10, weekly = 41) =>
  pool('claude-plan', { label: 'Claude plan', provider: 'claude', meters: [meter('five_hour', 'PT5H', fiveHour, 72 * MIN), meter('seven_day', 'P7D', weekly, 3 * DAY)] });

export const codex = (primary = 12, secondary = 20) =>
  pool('codex', { label: 'Codex', provider: 'codex', canRun: [...TEXT_TASKS, 'image'], meters: [meter('primary', 'PT5H', primary, 220 * MIN), meter('secondary', 'P7D', secondary, 5 * DAY)] });

export const deepseek = (balance = 150) =>
  pool('deepseek', { label: 'DeepSeek', provider: 'deepseek', kind: 'payg', meters: [{ id: 'balance', remaining: balance, unit: 'CNY' }] });

/** A credit pool; `expiresIn` (ms after NOW) makes it use-it-or-lose-it. */
export const credits = (id, balance, expiresIn, fields = {}) =>
  pool(id, { kind: 'credits', command: 'runner {task}', meters: [{ id: 'balance', remaining: balance, unit: 'USD' }], ...(expiresIn === undefined ? {} : { expiresAt: at(expiresIn) }), ...fields });

export const resetCredits = () =>
  pool('codex-reset-credits', { label: 'Codex reset credits', provider: 'codex', kind: 'reserve', reserve: true, meters: [{ id: 'balance', remaining: 1, unit: 'resets' }], expiresAt: at(13 * DAY) });

export function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
