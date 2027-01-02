/**
 * Configuration: built-in defaults, file lookup, deep merge.
 *
 * Lookup order (first hit wins):
 *   1. --config <path>                 explicit; it is an error if it does not exist
 *   2. ./poolguyswag.config.json       project-local
 *   3. $XDG_CONFIG_HOME/poolguyswag/config.json, then ~/.config/poolguyswag/config.json
 *   4. built-in defaults
 *
 * The user's file is deep-merged over DEFAULT_CONFIG: objects merge key by
 * key; arrays and scalars replace the default wholesale. The merged result is
 * validated and every problem is reported as "<path>: <reason>".
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { BUILTIN_POOL_IDS, DEFAULT_THRESHOLDS, ROUTE_EXPIRING } from './model.mjs';
import { ConfigError, validateConfig } from './config-validate.mjs';


export { ConfigError, validateConfig };

export const LOCAL_CONFIG_FILENAME = 'poolguyswag.config.json';
export const DEFAULT_PROBE_TIMEOUT_MS = 15_000;

const { CLAUDE_PLAN, CODEX, DEEPSEEK, OPENROUTER, COPILOT, GEMINI, CURSOR } = BUILTIN_POOL_IDS;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/**
 * Built-in defaults. Everything here can be overridden from a config file.
 */
export const DEFAULT_CONFIG = deepFreeze({
  /** Badge and routing thresholds (percentages are "used", 0–100). */
  thresholds: { ...DEFAULT_THRESHOLDS },

  /**
   * Manual pools the tool cannot probe, typically expiring API credits:
   * { id, label, provider, kind: "credits", balance, granted, unit: "USD",
   *   expiresAt, renews, balanceAsOf, canRun, complexTasks, command, note, url }
   */
  pools: [],

  /** Switch individual live probes off. */
  probes: { claude: true, codex: true, deepseek: true, openrouter: true, copilot: true, gemini: true, cursor: true },

  /** Per-probe timeout. A probe that takes longer is reported as failed. */
  probeTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS,

  /** Pay-as-you-go pools (kind "payg", such as DeepSeek) are never routed to unless true. */
  allowPayg: false,

  /** Reserve pools (emergency reset credits) are never routed to unless true. */
  allowReserve: false,

  /** Keep earlier quota readings in the private cache folder, to tell how fast a window is being used. */
  history: true,

  /**
   * Preference order per task type. Entries are pool ids; "@expiring" stands
   * for use-it-or-lose-it credits that expire within `expiringWithinDays`,
   * soonest expiry first. DeepSeek and OpenRouter are pay as you go: they keep
   * their place here but count only when `allowPayg` is on.
   *   code / research: burn expiring credits, then the Claude plan, Codex, DeepSeek
   *   review:          burn expiring credits, then Codex, the Claude plan, DeepSeek
   *   bulk:            cheapest first — DeepSeek, expiring credits, Codex, Claude plan
   *   image:           Codex only
   */
  routes: {
    code: [ROUTE_EXPIRING, CLAUDE_PLAN, CODEX, DEEPSEEK, CURSOR, COPILOT, GEMINI, OPENROUTER],
    review: [ROUTE_EXPIRING, CODEX, CLAUDE_PLAN, DEEPSEEK, CURSOR, COPILOT, GEMINI, OPENROUTER],
    research: [ROUTE_EXPIRING, CLAUDE_PLAN, CODEX, DEEPSEEK, CURSOR, COPILOT, GEMINI, OPENROUTER],
    bulk: [DEEPSEEK, ROUTE_EXPIRING, CODEX, CLAUDE_PLAN, OPENROUTER, GEMINI, COPILOT, CURSOR],
    image: [CODEX],
  },

  /**
   * Command template per pool. "{task}" must stand alone as one word: it is
   * replaced by the task text as a single argument, never through a shell.
   * Credentials are always taken from the environment, never the command line.
   *   claude-plan  Claude Code on the subscription
   *   claude-api   Claude Code billed to ANTHROPIC_API_KEY (API credits)
   *   codex        Codex CLI, non-interactive
   *   deepseek     an example DeepSeek-capable CLI that reads DEEPSEEK_API_KEY;
   *                replace it with whichever one you use
   */
  commands: {
    [CLAUDE_PLAN]: 'claude -p {task}',
    'claude-api': 'claude -p {task}',
    [CODEX]: 'codex exec {task}',
    [DEEPSEEK]: 'aider --model deepseek --message {task}',
    [OPENROUTER]: 'aider --model openrouter/auto --message {task}',
    [COPILOT]: 'copilot -p {task}',
    [GEMINI]: 'gemini -p {task}',
    [CURSOR]: 'agent -p {task}',
  },
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Deep-merge `override` over `base` without mutating either. Plain objects
 * merge recursively; everything else (arrays included) is replaced.
 */
export function mergeConfig(base, override) {
  if (override === undefined) return structuredClone(base);
  if (!isPlainObject(base) || !isPlainObject(override)) return structuredClone(override);
  const out = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(override)])) {
    if (UNSAFE_KEYS.has(key)) continue;
    out[key] = mergeConfig(base[key], override[key]);
  }
  return out;
}

/** Path for messages: the home directory is shown as "~". */
export function displayPath(path, home = homedir()) {
  return home && home.length > 1 && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

/**
 * Find the config file to use, following the lookup order above.
 * @param {{ explicitPath?: string, cwd?: string, env?: Record<string, string|undefined>, home?: string }} [options]
 * @returns {{ path: string|null, origin: 'flag'|'cwd'|'user'|'defaults' }}
 */
export function findConfigFile({ explicitPath, cwd = process.cwd(), env = process.env, home = homedir() } = {}) {
  if (explicitPath) {
    const path = resolve(cwd, explicitPath);
    if (!existsSync(path)) {
      throw new ConfigError('(path not shown): config file not found (given with --config)');
    }
    return { path, origin: 'flag' };
  }

  const local = join(cwd, LOCAL_CONFIG_FILENAME);
  if (existsSync(local)) return { path: local, origin: 'cwd' };

  const xdg = env?.XDG_CONFIG_HOME;
  const userDirs = [xdg && isAbsolute(xdg) ? xdg : null, home ? join(home, '.config') : null].filter(Boolean);
  for (const dir of userDirs) {
    const candidate = join(dir, 'poolguyswag', 'config.json');
    if (existsSync(candidate)) return { path: candidate, origin: 'user' };
  }
  return { path: null, origin: 'defaults' };
}

function readJson(path, shown) {
  let text;
  try {
    // stat follows symlinks; do not open a pipe or another special file as JSON.
    if (!statSync(path).isFile()) {
      throw new ConfigError('(path not shown): config file is not a regular file');
    }
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`${shown}: cannot read file (${error?.code ?? 'unknown error'})`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')); // tolerate a UTF-8 byte-order mark
  } catch (error) {
    const position = /line (\d+) column (\d+)/.exec(String(error?.message ?? ''));
    const where = position ? ` (line ${position[1]}, column ${position[2]})` : ' (syntax error)';
    throw new ConfigError(`${shown}: invalid JSON${where}`);
  }
}

/**
 * Merge a user config object over the defaults and validate the result.
 * @param {unknown} user   Parsed user config (may be undefined for "defaults only").
 * @param {string} [shown] Label used in error messages (the file path).
 * @returns {object} The effective config.
 */
export function resolveConfig(user, shown = 'config') {
  if (user !== undefined && !isPlainObject(user)) {
    const problems = validateConfig(user);
    throw new ConfigError(`${shown}: ${problems[0].reason}`, problems);
  }
  const config = mergeConfig(DEFAULT_CONFIG, user ?? {});
  const problems = validateConfig(config);
  if (problems.length > 0) {
    const lines = problems.map(({ path, reason }) => `  - ${path}: ${reason}`);
    throw new ConfigError(`${shown}: invalid config\n${lines.join('\n')}`, problems);
  }
  return config;
}

/**
 * Locate, read, merge and validate the configuration.
 * @param {{ explicitPath?: string, cwd?: string, env?: Record<string, string|undefined>, home?: string }} [options]
 * @returns {{ config: object, path: string|null, origin: 'flag'|'cwd'|'user'|'defaults' }}
 * @throws {ConfigError} with a message that names the file, the key path and the reason.
 */
export function loadConfig(options = {}) {
  const home = options.home ?? homedir();
  const { path, origin } = findConfigFile({ ...options, home });
  if (path === null) return { config: resolveConfig(undefined), path, origin };
  const shown = displayPath(path, home);
  return { config: resolveConfig(readJson(path, shown), shown), path, origin };
}
