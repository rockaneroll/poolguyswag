/**
 * The executor: runs the command a plan decided on — carefully.
 *
 *   - Dry run by default. Nothing is spawned unless `yes` is true and
 *     `dryRun` is not.
 *   - The command is an argv array handed straight to spawn (never a shell),
 *     with the task as exactly one argument.
 *   - Credentials only ever travel in the environment, never on the command
 *     line, and their values are never printed.
 *   - `spawn` is injectable, so tests never start a real CLI.
 *
 * Billing guard for the `claude` CLI: one binary serves two pools, and what
 * decides the bill is whether ANTHROPIC_API_KEY is in its environment. For a
 * subscription pool the key is removed from the child's env; for a credit
 * pool the run is refused when the key is missing, because it would silently
 * bill the subscription instead of the pool the plan announced.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { constants } from 'node:os';
import { basename } from 'node:path';
import { EXIT } from './args.mjs';
import { formatCommand, maskArgv } from './command.mjs';
import { redact, secretsFromEnv } from './redact.mjs';
import { STATUSES } from './model.mjs';

export const DRY_RUN_NOTICE = 'dry run: nothing executed (pass --yes to run)';
export const CLAUDE_BILLING_KEY = 'ANTHROPIC_API_KEY';
const COMMAND_NOT_FOUND = 127;

/**
 * Environment for the child process, plus what we did to it and why.
 * @param {import('./model.mjs').Pool|undefined} pool  The chosen pool.
 * @param {string[]|null} argv
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ env: object, notes: string[], blocker?: string }} `notes` and
 *          `blocker` name variables but never contain a value.
 */
export function prepareEnv(pool, argv, env = process.env) {
  const child = { ...env };
  const notes = [];
  let blocker;
  // The billing guard follows the executable, not the declared provider: any
  // pool that runs `claude` (e.g. a manual pool inheriting the built-in
  // template by its id) gets the same checks as a pool with provider 'claude'.
  if (pool && pool.provider !== 'claude' && basename(String(argv?.[0] ?? '')) === 'claude') {
    return prepareEnv({ ...pool, provider: 'claude' }, argv, env);
  }
  if (pool?.provider === 'claude' && basename(argv?.[0] ?? '') === 'claude') {
    const hasKey = typeof env[CLAUDE_BILLING_KEY] === 'string' && env[CLAUDE_BILLING_KEY].trim() !== '';
    if (pool.kind === 'subscription') {
      if (hasKey) {
        delete child[CLAUDE_BILLING_KEY];
        const why = pool.offPlan ? '' : ' so claude bills the subscription, not the API';
        notes.push(`${CLAUDE_BILLING_KEY} is removed from the child environment${why}`);
      }
    } else if (hasKey) {
      notes.push(`${CLAUDE_BILLING_KEY} from your environment bills this run to ${pool.label}`);
    } else {
      blocker = `${CLAUDE_BILLING_KEY} is not set, so claude would bill your subscription instead of ${pool.label} — export the key, or choose another pool with --pool`;
    }
  }
  return { env: child, notes, blocker };
}

/**
 * Spawn an argv with inherited stdio and resolve with its exit code.
 * Ctrl-C reaches the child through the terminal, so SIGINT is only held off
 * here; SIGTERM and SIGHUP are forwarded. Never rejects.
 * `childStdout: 'stderr'` sends the child's stdout to our stderr (file
 * descriptor 2), so that our own stdout carries nothing but what we print.
 * @returns {Promise<{ exitCode: number, error?: string }>}
 */
export function runArgv(argv, { spawn = nodeSpawn, env = process.env, proc = process, childStdout = 'inherit' } = {}) {
  return new Promise((resolve) => {
    let child;
    const forward = (signal) => () => {
      try {
        child?.kill?.(signal);
      } catch {
        // already gone
      }
    };
    const handlers = { SIGINT: () => {}, SIGTERM: forward('SIGTERM'), SIGHUP: forward('SIGHUP') };
    const finish = (exitCode, error) => {
      for (const [signal, handler] of Object.entries(handlers)) proc.removeListener?.(signal, handler);
      resolve(error ? { exitCode, error } : { exitCode });
    };
    const startError = (error) => {
      const missing = error?.code === 'ENOENT';
      const name = basename(String(argv[0]));
      const detail = missing ? 'command not found on PATH' : `error code ${error?.code || 'unknown'}`;
      finish(missing ? COMMAND_NOT_FOUND : EXIT.ERROR, `cannot start "${name}": ${detail}`);
    };
    const stdio = childStdout === 'stderr' ? ['inherit', 2, 'inherit'] : 'inherit';
    try {
      child = spawn(argv[0], argv.slice(1), { stdio, env, shell: false });
    } catch (error) {
      startError(error);
      return;
    }
    for (const [signal, handler] of Object.entries(handlers)) proc.on?.(signal, handler);
    child.on('error', startError);
    child.on('close', (code, signal) => finish(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}

/**
 * Run (or dry-run) a decision from plan().
 *
 * @param {ReturnType<typeof import('./router.mjs').plan>} decision
 * @param {object} [options]
 * @param {import('./model.mjs').Pool[]} [options.pools]  To look up the chosen pool (billing guard).
 * @param {boolean} [options.yes]      Really execute. Without it this is a dry run.
 * @param {boolean} [options.dryRun]   Forces a dry run even with `yes`.
 * @param {Function} [options.spawn]   Injectable child_process.spawn.
 * @param {object} [options.env]       Parent environment (default process.env).
 * @param {(line: string) => void} [options.log]  Receives each notice, before anything is spawned.
 * @param {object} [options.proc]      Signal source (default process).
 * @param {'inherit'|'stderr'} [options.childStdout]  Where the child's stdout goes (default 'inherit').
 * @param {boolean} [options.showTask]  Log the full command line instead of only its name and the task length (default false).
 * @returns {Promise<{ executed: boolean, dryRun: boolean, exitCode: number, notes: string[], problem?: string }>}
 *          `exitCode` is the child's own code after a real run; otherwise 0
 *          (dry run), 1 (refused / failed to start) or 3 (no eligible pool).
 */
export async function execute(decision, options = {}) {
  const { pools = [], yes = false, dryRun = false, spawn, env = process.env, log: sink = () => {}, proc, childStdout, showTask = false } = options;
  const secrets = secretsFromEnv(env).filter((value) => !STATUSES.includes(value));
  const mask = (text) => redact(text, { secrets, home: '' });
  const log = (line) => sink(mask(line)); // the argv handed to spawn stays unmasked
  const dry = !yes || dryRun;
  const pool = pools.find((candidate) => candidate.id === decision.chosen?.poolId);
  const prepared = prepareEnv(pool, decision.argv, env);
  const result = { executed: false, dryRun: dry, exitCode: EXIT.OK, notes: prepared.notes };
  const stop = (exitCode, problem, notice = problem) => {
    log(notice);
    return { ...result, exitCode, problem };
  };

  if (!decision.chosen) return stop(EXIT.NO_POOL, 'nothing executed: no eligible pool');
  let refusal = prepared.blocker;
  if (!decision.argv) refusal = `no command template for pool "${decision.chosen.poolId}"`;
  else if (decision.task.startsWith('-')) refusal = 'the task starts with "-" and could be read as an option by the target CLI';

  prepared.notes.forEach((note) => log(`note: ${note}`));
  if (dry) {
    if (refusal) log(`warning: --yes would refuse to run — ${refusal}`);
    log(DRY_RUN_NOTICE);
    return refusal ? { ...result, problem: refusal } : result;
  }
  if (refusal) return stop(EXIT.ERROR, refusal, `refusing to run: ${refusal}`);

  log(showTask ? `running: ${formatCommand(maskArgv(decision.argv, mask))}` : `running: ${basename(decision.argv[0])} (task: ${decision.task.length} chars)`);
  const { exitCode, error } = await runArgv(decision.argv, { spawn, env: prepared.env, proc, childStdout });
  if (error) return stop(exitCode, error, `error: ${error}`);
  return { ...result, executed: true, exitCode };
}
