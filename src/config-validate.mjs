/**
 * Config validation. `validateConfig` returns a flat list of
 * `{ path, reason }` problems so the CLI can print every mistake at once:
 *
 *   thresholds.warm: expected a number between 0 and 100, got "fifty"
 *   pools[0].id: "codex" is reserved by a built-in probe
 */
import { BUILTIN_POOL_IDS, KINDS, PROVIDERS, TASK_TYPES, isNum, toMs } from './model.mjs';
import { monthlyTime } from './monthly.mjs';
import { redact } from './redact.mjs';

/** Thrown for anything wrong with a config file. `problems` lists each issue. */
export class ConfigError extends Error {
  /** @param {string} message @param {{path: string, reason: string}[]} [problems] */
  constructor(message, problems = []) {
    super(message);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const TOP_LEVEL_KEYS = ['thresholds', 'pools', 'probes', 'probeTimeoutMs', 'allowPayg', 'allowReserve', 'history', 'routes', 'commands'];
const THRESHOLD_KEYS = ['warm', 'tight', 'shortWindowBlockHeavy', 'expiringWithinDays', 'minCreditBalance'];
const PROBE_KEYS = ['claude', 'codex', 'deepseek', 'openrouter', 'copilot', 'gemini', 'cursor'];
const POOL_KEYS = ['id', 'label', 'provider', 'kind', 'balance', 'granted', 'unit', 'expiresAt', 'renews', 'balanceAsOf', 'canRun', 'complexTasks', 'command', 'note', 'url'];

const POOL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** ACP units: an ISO 4217 code (three uppercase letters) or a lowercase unit. */
const UNIT_RE = /^(?:[A-Z]{3}|[a-z][a-z0-9_-]*)$/;
const RESERVED_IDS = new Set(Object.values(BUILTIN_POOL_IDS));
const TASK_PLACEHOLDER = '{task}';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Keys like "$schema", "_comment" or "//" are allowed anywhere and ignored. */
const isAnnotation = (key) => /^(?:\$|_|\/\/)/.test(key);

/** Short, redacted rendering of a bad value for an error message. */
function show(value) {
  if (value === undefined) return 'nothing';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'an object';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'number') return 'a number';
  return `a ${typeof value}`;
}

/**
 * Validate a complete (already merged) config object.
 * @param {unknown} config
 * @returns {{path: string, reason: string}[]} Empty when the config is valid.
 */
export function validateConfig(config) {
  const problems = [];
  const fail = (path, reason) => problems.push({ path, reason });

  // Each helper treats `undefined` as "not set" (fine) and returns true only
  // when the value is present and valid.
  const object = (path, value, allowedKeys) => {
    if (value === undefined) return false;
    if (!isObject(value)) return fail(path, 'expected an object'), false;
    if (allowedKeys) {
      for (const key of Object.keys(value)) {
        if (!allowedKeys.includes(key) && !isAnnotation(key)) {
          fail(path || '(root)', `unknown key (not shown) (allowed: ${allowedKeys.join(', ')})`);
        }
      }
    }
    return true;
  };
  const number = (path, value, { min = 0, max = Infinity, above } = {}) => {
    if (value === undefined) return false;
    const inRange = isNum(value) && value >= min && value <= max && (above === undefined || value > above);
    if (inRange) return true;
    const range = above !== undefined ? `greater than ${above}` : max === Infinity ? `>= ${min}` : `between ${min} and ${max}`;
    return fail(path, `expected a number ${range}, got ${show(value)}`), false;
  };
  const boolean = (path, value) => {
    if (value === undefined || typeof value === 'boolean') return value !== undefined;
    return fail(path, `expected true or false, got ${show(value)}`), false;
  };
  const string = (path, value) => {
    if (value === undefined) return false;
    if (typeof value === 'string' && value.trim() !== '') return true;
    return fail(path, `expected a non-empty string, got ${show(value)}`), false;
  };
  const oneOf = (path, value, allowed) => {
    if (value === undefined || allowed.includes(value)) return value !== undefined;
    return fail(path, `expected one of ${allowed.join(', ')}; got ${show(value)}`), false;
  };
  const command = (path, value) => {
    if (typeof value !== 'string') return void fail(path, 'expected a non-empty string');
    if (!string(path, value)) return;
    if (!value.trim().split(/\s+/).includes(TASK_PLACEHOLDER)) {
      fail(path, `must contain ${TASK_PLACEHOLDER} as its own word (the task is passed as one argument)`);
    }
  };
  const taskTypes = (path, value) => {
    if (value === undefined) return;
    if (!Array.isArray(value)) return void fail(path, `expected an array of task types, got ${show(value)}`);
    value.forEach((type, i) => oneOf(`${path}[${i}]`, type ?? null, TASK_TYPES));
  };

  if (!isObject(config)) {
    fail('(root)', `expected a JSON object, got ${show(config)}`);
    return problems;
  }
  object('', config, TOP_LEVEL_KEYS);

  // thresholds
  const t = config.thresholds;
  if (object('thresholds', t, THRESHOLD_KEYS)) {
    for (const key of ['warm', 'tight', 'shortWindowBlockHeavy']) number(`thresholds.${key}`, t[key], { max: 100 });
    number('thresholds.expiringWithinDays', t.expiringWithinDays);
    number('thresholds.minCreditBalance', t.minCreditBalance);
    if (isNum(t.warm) && isNum(t.tight) && t.warm > t.tight) {
      fail('thresholds.warm', 'must not be greater than thresholds.tight');
    }
  }

  // probes, scalars
  if (object('probes', config.probes, PROBE_KEYS)) {
    for (const key of PROBE_KEYS) boolean(`probes.${key}`, config.probes[key]);
  }
  number('probeTimeoutMs', config.probeTimeoutMs, { min: 100, max: 600_000 });
  boolean('allowPayg', config.allowPayg);
  boolean('allowReserve', config.allowReserve);
  boolean('history', config.history);

  // routes: task type -> ordered list of pool ids (or the "@expiring" placeholder)
  if (object('routes', config.routes)) {
    for (const [type, list] of Object.entries(config.routes)) {
      const path = `routes.${type}`;
      if (isAnnotation(type)) continue;
      if (!TASK_TYPES.includes(type)) fail('routes', `unknown task type (not shown) (allowed: ${TASK_TYPES.join(', ')})`);
      else if (!Array.isArray(list)) fail(path, `expected an array of pool ids, got ${show(list)}`);
      else {
        list.forEach((id, i) => {
          const ok = typeof id === 'string' && (id === '@expiring' || /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id));
          if (!ok) fail(`${path}[${i}]`, 'expected a pool id or "@expiring"');
        });
      }
    }
  }

  // commands: pool id -> command template
  if (object('commands', config.commands)) {
    for (const [id, template] of Object.entries(config.commands)) {
      if (isAnnotation(id)) continue;
      if (!POOL_ID_RE.test(id)) {
        fail('commands', 'invalid key (not shown)');
        command('commands', template ?? null);
      } else {
        command(`commands.${id}`, template ?? null);
      }
    }
  }

  // pools: manual / config pools
  if (config.pools !== undefined && !Array.isArray(config.pools)) {
    fail('pools', `expected an array, got ${show(config.pools)}`);
  }
  const seenIds = new Set();
  (Array.isArray(config.pools) ? config.pools : []).forEach((pool, i) => {
    const path = `pools[${i}]`;
    if (!object(path, pool ?? null, POOL_KEYS)) return;
    if (pool.id === undefined) fail(`${path}.id`, 'is required');
    else if (string(`${path}.id`, pool.id)) {
      if (!POOL_ID_RE.test(pool.id)) fail(`${path}.id`, 'use lowercase letters, digits, ".", "_" or "-"');
      else if (RESERVED_IDS.has(pool.id)) fail(`${path}.id`, 'this id is reserved by a built-in probe');
      else if (seenIds.has(pool.id)) fail(`${path}.id`, 'duplicate pool id');
      seenIds.add(pool.id);
    }
    string(`${path}.label`, pool.label);
    oneOf(`${path}.provider`, pool.provider, PROVIDERS);
    oneOf(`${path}.kind`, pool.kind, KINDS);
    number(`${path}.balance`, pool.balance);
    number(`${path}.granted`, pool.granted, { above: 0 });
    if (string(`${path}.unit`, pool.unit) && !UNIT_RE.test(pool.unit)) {
      fail(`${path}.unit`, `expected an ISO 4217 code like "USD" or a lowercase unit like "credits"; got ${show(pool.unit)}`);
    }
    if (oneOf(`${path}.renews`, pool.renews, ['monthly'])) {
      if (pool.expiresAt === undefined) fail(`${path}.expiresAt`, 'is required for a renewing pool');
      if (pool.balance !== undefined && pool.balanceAsOf === undefined) {
        fail(`${path}.balanceAsOf`, 'is required for a balance on a renewing pool');
      }
    }
    for (const key of ['expiresAt', 'balanceAsOf']) {
      const value = pool[key];
      const parse = pool.renews === 'monthly' || key === 'balanceAsOf' ? monthlyTime : toMs;
      if (value !== undefined && (typeof value !== 'string' || parse(value) === undefined)) {
        fail(`${path}.${key}`, `expected an ISO 8601 date such as "2027-01-31T00:00:00Z", got ${show(value)}`);
      }
    }
    taskTypes(`${path}.canRun`, pool.canRun);
    boolean(`${path}.complexTasks`, pool.complexTasks);
    if (pool.command !== undefined) command(`${path}.command`, pool.command);
    string(`${path}.note`, pool.note);
    if (string(`${path}.url`, pool.url) && !/^https?:\/\/\S+$/.test(pool.url)) {
      fail(`${path}.url`, `expected an absolute http(s) URL, got ${show(pool.url)}`);
    }
  });

  return problems;
}
