/** CLI commands take their I/O through `io` and return an exit code. */
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toAcp, toAcpJsonRpc } from './acp.mjs';
import { EXIT, UsageError, parseArgs } from './args.mjs';
import { completionScript } from './completion.mjs';
import { ConfigError, displayPath, loadConfig, resolveConfig } from './config.mjs';
import { limitsFile, readClaudeLimits, saveClaudeLimits } from './claude-limits.mjs';
import { readClaudeToken } from './claude-token.mjs';
import { disclose, disclosePools, shownValue } from './disclose.mjs';
import { editNotice } from './edits.mjs';
import { execute } from './exec.mjs';
import { HandoffError, readWork, renderHandoff, withHandoff } from './handoff.mjs';
import { helpFor } from './help.mjs';
import { runAcpServer } from './acp-server.mjs';
import { runMcpServer } from './mcp.mjs';
import { onlyPool } from './only-pool.mjs';
import { COMPLEXITIES, STATUSES, TASK_TYPES, toIso, withStatus } from './model.mjs';
import { collectPools } from './probes/index.mjs';
import { historyFile, trackPace } from './history.mjs';
import { hideSecrets, redact, redactDeep, sanitizeError, secretsFromEnv } from './redact.mjs';
import { colorEnabled, renderBudget, renderPlan } from './render.mjs';
import { RouterError, plan } from './router.mjs';
import { safeText } from './safe-text.mjs';
import { installSkill, readSkill } from './skill.mjs';
import { cacheFile, readStdinJson, renderStatusline, runStatusline } from './statusline.mjs';
import { TRUST_FLAG, commandTrust } from './trust.mjs';
import { NAME, VERSION } from './version.mjs';
import { parseInterval } from './watch.mjs';
import { runWatch } from './watch-loop.mjs';

export { EXIT };

export const HELP = `${NAME} ${VERSION} — route each coding-agent task to the right paid pool

Usage: ${NAME} <command> [options]        (alias: pgs)

Commands
  budget [--pool <id>] [--json | --acp] usage, resets, expiry
  plan "<task>" [routing options]       pick the pool for a task and explain why
  exec "<task>" [routing options] [--dry-run] [--yes] [--expect <id>]
                [--trust-project-config]
                                        plan, then run the command; a dry run
                                        unless --yes is given
  handoff ["<note>"]                    sum up the unfinished work in this folder
                                        for the next agent
  watch [--interval <s>] [--pool <id>]  live panel (r refreshes, q quits)
  statusline [--demo]                   one line for Claude Code's status bar
  skill [--print | --install claude|codex [--dest <dir>] [--force]]
                                        print or install the agent skill
  mcp [--demo] [--config <path>]        stdio MCP server: read-only pgs_* tools
  acp [--demo] [--config <path>]        answer ACP quota/status over stdio (Draft)
  completion bash|zsh|fish              print a shell completion script
  help [command]                        this page, or the help of one command
                                        (same as: <command> --help)

Routing options
  --type <code|review|research|bulk|image>   task type (default: code)
  --complexity <complex|normal>              default: normal; complex = heavy
  --pool <id>          use this pool, even when tight; a pay-as-you-go or
                       reserve pool also needs its --allow flag
  --allow-payg         let pay-as-you-go pools be selected (this spends money)
  --allow-reserve      let emergency reserve credits be selected
  --allow-edits        let the built-in claude, codex, gemini or copilot
                       command change files without asking
  --handoff            add a summary of the unfinished work to the task
  --json               print the decision as JSON
  --show-task          print the task text and command arguments (masked,
                       best effort)

Exec options
  --expect <id>        refuse to run unless the plan chooses this pool
  --trust-project-config
                       allow --yes to run a project-local config command

Common options
  --demo               built-in sample data: probes nothing, runs nothing, and
                       ignores config files unless --config is given
  --config <path>      config file (default: ./poolguyswag.config.json, then
                       ~/.config/poolguyswag/config.json)
  --no-color           plain output (also NO_COLOR, or when not a terminal;
                       statusline colors unless NO_COLOR)
  -h, --help   -V, --version

Budget formats: --json = normalized pools with status; --acp = ACP "Quotas and
Limits" snapshot (Draft, unstable); --acp --jsonrpc wraps it as a notification.

Exit codes: 0 ok · 1 error · 2 usage error · 3 no eligible pool (plan, exec)
            exec --yes exits with the code of the command it ran
Try it:     ${NAME} budget --demo
`;

/** What the probes get: the injected I/O, the plan limits statusline stored, and earlier readings for the pace. */
const probeDeps = (ctx) => ({
  ...ctx.deps,
  claudeLimits: (now) => readClaudeLimits(limitsFile(ctx), now),
  claudeToken: () => readClaudeToken(ctx),
  trackPace: ctx.deps?.trackPace ?? ((pools, now) => trackPace(historyFile(ctx), pools, now)),
});

/** The config a command runs with; --demo ignores config files unless --config is given. */
const readConfig = (flags, ctx) => (flags.demo === true && !flags.config
  ? { config: resolveConfig(undefined), path: null, origin: 'defaults' }
  : loadConfig({ explicitPath: flags.config, cwd: ctx.cwd, env: ctx.env, home: ctx.home }));

async function loadPools(flags, ctx, extraDeps = {}) {
  const demo = flags.demo === true;
  const { config, path, origin } = readConfig(flags, ctx);
  const now = ctx.now();
  const pools = await collectPools({ config, demo, deps: { ...probeDeps(ctx), env: ctx.env, now, ...extraDeps } });
  return { config, pools, now, demo, path, origin };
}

async function budget(flags, _positionals, ctx) {
  if (flags.json && flags.acp) throw new UsageError('choose one of --json or --acp', 'budget');
  if (flags.jsonrpc && !flags.acp) throw new UsageError('--jsonrpc only applies together with --acp', 'budget');
  if (flags.pool && flags.jsonrpc) throw new UsageError('--pool cannot be used with --jsonrpc: a notification must include all pools', 'budget');
  const { config, pools: allPools, now, demo } = await loadPools(flags, ctx);
  const pools = onlyPool(allPools, flags.pool, 'budget');
  const options = { thresholds: config.thresholds, now };
  if (flags.acp) {
    const snapshot = toAcp(pools, options);
    ctx.json(flags.jsonrpc ? toAcpJsonRpc(snapshot) : snapshot);
  } else if (flags.json) {
    const shownPools = disclosePools(withStatus(pools, options), { showTask: flags['show-task'] === true });
    ctx.json({ version: VERSION, generatedAt: toIso(now), ...(demo ? { demo: true } : {}), pools: shownPools });
  } else {
    ctx.out(renderBudget(pools, {
      ...options, filtered: Boolean(flags.pool), allowPayg: config.allowPayg, demo, color: ctx.color, mask: ctx.mask,
    }));
  }
  return EXIT.OK;
}

/**
 * exec --expect <id>: plan and exec are separate runs, and quotas can move in
 * between. Returns the refusal when the plan no longer chooses the pool the
 * user approved; undefined when it does, or when --expect was not given.
 */
function unexpectedPool(decision, expected) {
  const chosen = decision.chosen?.poolId;
  if (expected === undefined || chosen === expected) return undefined;
  return `refusing to run: the plan now chooses ${chosen ?? 'no pool'} instead of the approved pool ${shownValue(expected)} - run plan again and confirm`;
}

/** plan and exec share everything up to the decision. */
const route = (run) => async (flags, positionals, ctx) => {
  const command = run ? 'exec' : 'plan';
  let task = positionals.join(' ').trim();
  const { type = 'code', complexity = 'normal' } = flags;
  if (!task) throw new UsageError(`missing task: ${NAME} ${command} "<task>"`, command);
  if (!TASK_TYPES.includes(type)) throw new UsageError(`--type must be one of: ${TASK_TYPES.join(', ')}`, command);
  if (!COMPLEXITIES.includes(complexity)) throw new UsageError(`--complexity must be one of: ${COMPLEXITIES.join(', ')}`, command);

  const { config, pools, now, demo, path, origin } = await loadPools(flags, ctx);
  const allowEdits = flags['allow-edits'] === true;
  if (flags.handoff) task = await withHandoff(task, { cwd: ctx.cwd, env: ctx.env, mask: ctx.mask });
  const decision = plan({ task, type, complexity, pool: flags.pool, pools, config, now, allowPayg: flags['allow-payg'] === true, allowReserve: flags['allow-reserve'] === true, allowEdits });
  // Demo pools are not the user's pools: with --demo nothing is ever executed.
  const dryRun = !run || !flags.yes || flags['dry-run'] === true || demo;
  const trust = commandTrust(decision, { pools, config, origin, path, cwd: ctx.cwd, home: ctx.home, trusted: flags[TRUST_FLAG] === true, live: !dryRun });
  const showTask = flags['show-task'] === true;
  const view = disclose(decision, { showTask, mask: ctx.mask });
  if (flags.json) ctx.json({ ...view, ...(trust.source ? { commandSource: trust.source } : {}), ...(demo ? { demo: true } : {}), ...(run ? { dryRun } : {}) });
  else ctx.out(renderPlan(view, { color: ctx.color, demo, showTask, mask: ctx.mask }));
  if (!flags.json) trust.lines.forEach((text) => ctx.out(safeText(ctx.mask(text))));
  if (trust.refusal) return ctx.err(trust.refusal), EXIT.ERROR; // nothing is spawned without the opt-in
  if (!run) return decision.chosen ? EXIT.OK : EXIT.NO_POOL;
  const mismatch = unexpectedPool(decision, flags.expect);
  if (mismatch) return ctx.err(mismatch), EXIT.ERROR; // nothing is spawned, even with --yes

  const log = (line) => (flags.json ? ctx.err : ctx.out)(safeText(ctx.mask(line))); // keep stdout pure JSON with --json
  if (!flags.json) log('');
  if (demo && flags.yes) log('note: --yes is ignored with --demo');
  const chosenPool = pools.find((pool) => pool.id === decision.chosen?.poolId);
  const notice = chosenPool && editNotice(chosenPool, config, { type, allowEdits });
  if (notice) log(notice);
  const childStdout = flags.json ? 'stderr' : 'inherit'; // the command must not write into the JSON either
  const result = await execute(decision, { pools, yes: true, dryRun, spawn: ctx.spawn, env: ctx.env, log, childStdout, showTask });
  return result.exitCode;
};

/** handoff: sum up the unfinished work in this folder for the next agent. */
async function handoff(_flags, positionals, ctx) {
  // A known secret can have several lines, so it goes first. The rest is masked line by line:
  // ctx.out masks the text as a whole, which can swallow line ends.
  const note = ctx.hide(positionals.join(' ').trim()).split('\n').map((line) => ctx.mask(line)).join('\n');
  ctx.stdout.write(`${renderHandoff(await readWork({ cwd: ctx.cwd, env: ctx.env, mask: ctx.mask }), { note })}\n`);
  return EXIT.OK;
}

async function skill(flags, _positionals, ctx) {
  if (flags.install === undefined) {
    if (flags.dest || flags.force) throw new UsageError('--dest and --force only apply together with --install', 'skill');
    ctx.out(flags.print ? readSkill() : `Usage: ${NAME} skill --print | --install claude|codex [--dest <dir>] [--force]`);
    return EXIT.OK;
  }
  if (flags.print) throw new UsageError('choose one of --print or --install', 'skill');
  try {
    const { file, status } = installSkill({ target: flags.install, dest: flags.dest, force: flags.force === true, home: ctx.home, cwd: ctx.cwd });
    ctx.out(`skill ${status}: ${displayPath(file, ctx.home)}`);
    return EXIT.OK;
  } catch (error) {
    if (error?.code === 'EINVAL') throw new UsageError(error.message, 'skill');
    throw error;
  }
}

/** watch: a live panel. The route shown is what plan would pick with this config, never the reserve. */
async function watch(flags, _positionals, ctx) {
  const intervalS = parseInterval(flags.interval);
  const { type = 'code', complexity = 'normal' } = flags;
  if (!TASK_TYPES.includes(type)) throw new UsageError(`--type must be one of: ${TASK_TYPES.join(', ')}`, 'watch');
  if (!COMPLEXITIES.includes(complexity)) throw new UsageError(`--complexity must be one of: ${COMPLEXITIES.join(', ')}`, 'watch');
  const controller = new AbortController();
  let first;
  const load = async () => {
    if (first) { const loaded = first; first = undefined; return loaded; }
    const { config, pools, now } = await loadPools(flags, ctx, { signal: controller.signal });
    return { pools, config, now };
  };
  if (flags.pool) { first = await load(); onlyPool(first.pools, flags.pool, 'watch'); }
  const decide = (pools, config, now) => plan({ task: 'pgs watch', type, complexity, pools, config, now, allowReserve: false });
  return runWatch({ load, decide, poolId: flags.pool, stdout: ctx.stdout, stdin: ctx.stdin, color: ctx.color, mask: ctx.mask, intervalS, bell: flags.bell === true, demo: flags.demo === true, now: ctx.now, timers: ctx.timers, signals: ctx.signals, onExit: ctx.exit, onStop: () => controller.abort() });
}

/** The CLI entry file: statusline starts it again in the background to refresh its cache. */
const BIN_PATH = fileURLToPath(new URL('../bin/poolguyswag.mjs', import.meta.url));

/**
 * statusline: one line for Claude Code's status bar. It serves the cached line
 * and refreshes it in a detached run (--refresh), so it never waits on a probe.
 */
async function statusline(flags, _positionals, ctx) {
  if (flags.demo && flags.refresh) throw new UsageError('choose one of --demo or --refresh', 'statusline');
  const stdinJson = flags.refresh ? null : await readStdinJson(ctx.stdin);
  if (!flags.demo) saveClaudeLimits(limitsFile(ctx), stdinJson, ctx.now().getTime());
  const candidate = [stdinJson?.workspace?.current_dir, stdinJson?.cwd].find((dir) => typeof dir === 'string' && isAbsolute(dir)) ?? ctx.cwd;
  // The detached refresh sees the real path as its process.cwd(), so the cache key uses it too.
  const real = (dir) => {
    try {
      return realpathSync(dir);
    } catch {
      return undefined;
    }
  };
  const cwd = real(candidate) ?? real(ctx.cwd) ?? ctx.cwd;
  // Claude Code pipes stdout but renders ANSI, so "not a terminal" does not turn color off here.
  const color = flags['no-color'] !== true && !ctx.env.NO_COLOR && ctx.env.TERM !== 'dumb';
  const configPath = flags.config ? resolve(cwd, flags.config) : undefined;
  const key = JSON.stringify({ config: configPath ?? null, cwd });
  const file = cacheFile({ env: ctx.env, home: ctx.home ?? homedir(), key });
  const compute = async () => {
    const { config, pools, now } = await loadPools({ ...flags, ...(configPath ? { config: configPath } : {}) }, { ...ctx, cwd });
    let decision = null;
    try {
      decision = plan({ task: 'pgs statusline', pools, config, now });
    } catch {
      decision = null;
    }
    const view = { pools, decision, now, thresholds: config.thresholds, mask: ctx.mask };
    // Both strings are cached, so they are masked before they leave this function.
    return { line: ctx.mask(renderStatusline({ ...view, color: false })), colored: ctx.mask(renderStatusline({ ...view, color: true })) };
  };
  const write = (text) => ctx.stdout.write(`${ctx.mask(String(text))}\n`);
  const spawnRefresh = (token) => {
    const child = ctx.backgroundSpawn(process.execPath, [BIN_PATH, 'statusline', '--refresh', ...(configPath ? ['--config', configPath] : [])], { cwd, env: { ...ctx.env, POOLGUYSWAG_REFRESH_TOKEN: token }, detached: true, stdio: 'ignore', windowsHide: true });
    if (typeof child?.once !== 'function') {
      child?.unref?.();
      return Promise.resolve();
    }
    return new Promise((started, failed) => {
      child.once('spawn', () => {
        child.unref?.();
        started();
      });
      child.once('error', failed);
    });
  };
  return runStatusline({ mode: flags.demo ? 'demo' : flags.refresh ? 'refresh' : 'serve', file, now: ctx.now, color, compute, write, spawnRefresh, token: flags.refresh ? ctx.env.POOLGUYSWAG_REFRESH_TOKEN : undefined });
}

const stdio = (run) => async (flags, _positionals, ctx) => {
  const { config } = readConfig(flags, ctx);
  await run({ stdin: ctx.stdin, stdout: ctx.stdout, config, deps: probeDeps(ctx), env: ctx.env, home: ctx.home, now: ctx.now, defaultDemo: flags.demo === true });
  return EXIT.OK;
};

function completion(_flags, positionals, ctx) {
  ctx.out(completionScript(positionals));
  return EXIT.OK;
}

const COMMANDS = {
  budget, plan: route(false), exec: route(true), handoff, watch, statusline, skill,
  mcp: stdio(runMcpServer), acp: stdio(runAcpServer), completion,
};

/**
 * Run the CLI.
 * @param {string[]} [argv]  Arguments after the script name.
 * @param {{ stdout?: object, stderr?: object, env?: object, cwd?: string, home?: string,
 *           now?: (() => Date)|Date|number|string, deps?: object, spawn?: Function,
 *           stdin?: object, signals?: object, timers?: object, backgroundSpawn?: Function,
 *           exit?: (code: number) => void }} [io]
 *        `deps` (spawn/fetch/which) feeds the probes; `spawn` runs the exec command;
 *        `stdin`, `signals` and `timers` drive watch; `exit` lets watch end the
 *        process on q / Ctrl-C; `backgroundSpawn` starts the statusline refresh.
 * @returns {Promise<number>} Exit code (see EXIT).
 */
export async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  // Status words are protocol values, not secrets.
  const secrets = secretsFromEnv(env).filter((value) => !STATUSES.includes(value));
  // Everything printed is masked first; only what is printed, never what is run.
  const mask = (value) => redactDeep(value, { secrets, home: '' });
  const line = (stream) => (text) => {
    const safe = mask(String(text));
    stream.write(safe.endsWith('\n') ? safe : `${safe}\n`);
  };
  const ctx = {
    env, cwd: io.cwd ?? process.cwd(), home: io.home, deps: io.deps ?? {}, spawn: io.spawn,
    stdout, stdin: io.stdin ?? process.stdin, signals: io.signals ?? process, timers: io.timers ?? globalThis,
    backgroundSpawn: io.backgroundSpawn ?? spawn, exit: io.exit,
    now: typeof io.now === 'function' ? io.now : () => (io.now === undefined ? new Date() : new Date(io.now)),
    mask, hide: (text) => hideSecrets(text, secrets), out: line(stdout), err: line(stderr), json: (value) => stdout.write(`${JSON.stringify(mask(value), null, 2)}\n`),
  };
  try {
    const { command, flags, positionals } = parseArgs(argv);
    ctx.color = colorEnabled({ stream: stdout, env, noColor: flags['no-color'] === true });
    if (flags.version) return ctx.out(`${NAME} ${VERSION}`), EXIT.OK;
    if (flags.help || command === undefined || command === 'help') {
      // "<command> --help" and "help <command>" show that command's own page.
      return ctx.out(helpFor(command === 'help' ? positionals[0] : command, HELP)), EXIT.OK;
    }
    return await COMMANDS[command](flags, positionals, ctx);
  } catch (error) {
    const usage = error instanceof UsageError || error instanceof RouterError;
    const expected = usage || error instanceof ConfigError || error?.code === 'EEXIST' || error instanceof HandoffError;
    ctx.err(`${NAME}: ${expected ? redact(error.message, { secrets }) : sanitizeError(error, { secrets, maxLength: 300 })}`);
    if (usage) ctx.err(`Run "${NAME} --help" for usage.`);
    return usage ? EXIT.USAGE : EXIT.ERROR;
  }
}
