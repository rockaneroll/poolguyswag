/**
 * Shared building blocks for probes: static descriptors of the built-in pools
 * and small factories that keep every Pool the same shape.
 */
import { BUILTIN_POOL_IDS, toIso } from '../model.mjs';

const TEXT_TASKS = Object.freeze(['code', 'review', 'research', 'bulk']);

/** Task types a provider's pools can serve unless a pool says otherwise. */
export const DEFAULT_CAN_RUN = Object.freeze({
  claude: TEXT_TASKS,
  codex: Object.freeze([...TEXT_TASKS, 'image']),
  deepseek: TEXT_TASKS,
  openrouter: TEXT_TASKS,
  copilot: TEXT_TASKS,
  gemini: TEXT_TASKS,
  cursor: TEXT_TASKS,
  manual: TEXT_TASKS,
});

export const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';
export const CODEX_USAGE_URL = 'https://chatgpt.com/settings/usage';
export const DEEPSEEK_USAGE_URL = 'https://platform.deepseek.com/usage';
export const OPENROUTER_USAGE_URL = 'https://openrouter.ai/settings/keys';
export const COPILOT_USAGE_URL = 'https://github.com/settings/copilot';
export const GEMINI_USAGE_URL = 'https://aistudio.google.com/';
export const CURSOR_USAGE_URL = 'https://cursor.com/dashboard';

/** Descriptors of the pools the built-in probes emit. */
export const POOL_DEFS = Object.freeze({
  claudePlan: Object.freeze({
    id: BUILTIN_POOL_IDS.CLAUDE_PLAN,
    label: 'Claude plan',
    provider: 'claude',
    kind: 'subscription',
    canRun: DEFAULT_CAN_RUN.claude,
    url: CLAUDE_USAGE_URL,
  }),
  codex: Object.freeze({
    id: BUILTIN_POOL_IDS.CODEX,
    label: 'Codex',
    provider: 'codex',
    kind: 'subscription',
    canRun: DEFAULT_CAN_RUN.codex,
    url: CODEX_USAGE_URL,
  }),
  codexCredits: Object.freeze({
    id: BUILTIN_POOL_IDS.CODEX_CREDITS,
    label: 'Codex credits',
    provider: 'codex',
    kind: 'credits',
    canRun: DEFAULT_CAN_RUN.codex,
    url: CODEX_USAGE_URL,
  }),
  codexResetCredits: Object.freeze({
    id: BUILTIN_POOL_IDS.CODEX_RESET_CREDITS,
    label: 'Codex reset credits',
    provider: 'codex',
    kind: 'reserve',
    reserve: true,
    canRun: DEFAULT_CAN_RUN.codex,
    url: CODEX_USAGE_URL,
  }),
  deepseek: Object.freeze({
    id: BUILTIN_POOL_IDS.DEEPSEEK,
    label: 'DeepSeek',
    provider: 'deepseek',
    kind: 'payg',
    canRun: DEFAULT_CAN_RUN.deepseek,
    url: DEEPSEEK_USAGE_URL,
  }),
  openrouter: Object.freeze({
    id: BUILTIN_POOL_IDS.OPENROUTER,
    label: 'OpenRouter',
    provider: 'openrouter',
    kind: 'payg',
    canRun: DEFAULT_CAN_RUN.openrouter,
    url: OPENROUTER_USAGE_URL,
  }),
  copilot: Object.freeze({
    id: BUILTIN_POOL_IDS.COPILOT,
    label: 'GitHub Copilot',
    provider: 'copilot',
    kind: 'subscription',
    canRun: DEFAULT_CAN_RUN.copilot,
    url: COPILOT_USAGE_URL,
  }),
  gemini: Object.freeze({
    id: BUILTIN_POOL_IDS.GEMINI,
    label: 'Gemini CLI',
    provider: 'gemini',
    kind: 'subscription',
    canRun: DEFAULT_CAN_RUN.gemini,
    url: GEMINI_USAGE_URL,
  }),
  cursor: Object.freeze({
    id: BUILTIN_POOL_IDS.CURSOR,
    label: 'Cursor',
    provider: 'cursor',
    kind: 'subscription',
    canRun: DEFAULT_CAN_RUN.cursor,
    url: CURSOR_USAGE_URL,
  }),
});

/**
 * Build a Pool from a descriptor. Optional fields that are `undefined` are
 * left out entirely, so "not reported" never shows up as a key.
 * @param {{ id: string, label: string, provider: string, kind: string, canRun?: readonly string[], url?: string, reserve?: boolean }} def
 * @param {{ now?: Date|number|string, source?: string, probe?: object, meters?: object[], [extra: string]: unknown }} [fields]
 * @returns {import('../model.mjs').Pool}
 */
export function makePool(def, fields = {}) {
  const { now, source = 'live', probe = { ok: true }, meters = [], ...extra } = fields;
  const pool = {
    id: def.id,
    label: def.label,
    provider: def.provider,
    kind: def.kind,
    source,
    checkedAt: toIso(now) ?? new Date().toISOString(),
    probe,
    meters,
  };
  if (def.reserve) pool.reserve = true;
  pool.canRun = [...(def.canRun ?? [])];
  if (def.url) pool.url = def.url;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) pool[key] = value;
  }
  return pool;
}

/** A pool whose probe ran and failed. `error` must already be sanitized. */
export function failedPool(def, error, now) {
  return makePool(def, { now, probe: { ok: false, error } });
}

/** A pool whose probe never ran ("not installed", "not configured"). Not an error. */
export function skippedPool(def, reason, now, note) {
  return makePool(def, { now, probe: { ok: false, skipped: reason }, note });
}

/**
 * The JSON body of a response. The parser's own message quotes the body, so a
 * body that is not JSON is reported by request name only. Other failures, such
 * as a timeout while reading, keep their own error.
 */
export async function readJson(response, label) {
  try {
    return await response.json();
  } catch (error) {
    if (error?.name === 'SyntaxError') throw new Error(`${label} returned invalid JSON`);
    throw error;
  }
}

/**
 * Command template for a pool: its own `command`, else `commands[pool.id]`,
 * else the provider default (Claude subscription -> "claude-plan", Claude
 * credits -> "claude-api", Codex -> "codex", DeepSeek -> "deepseek").
 * Informational pools (empty `canRun`) get none.
 */
export function commandFor(pool, commands = {}) {
  if (pool.command) return pool.command;
  if (!pool.canRun?.length) return undefined;
  if (Object.hasOwn(commands, pool.id)) return commands[pool.id];
  const key = {
    claude: pool.kind === 'subscription' ? BUILTIN_POOL_IDS.CLAUDE_PLAN : 'claude-api',
    codex: BUILTIN_POOL_IDS.CODEX,
    deepseek: BUILTIN_POOL_IDS.DEEPSEEK,
    openrouter: BUILTIN_POOL_IDS.OPENROUTER,
    copilot: BUILTIN_POOL_IDS.COPILOT,
    gemini: BUILTIN_POOL_IDS.GEMINI,
    cursor: BUILTIN_POOL_IDS.CURSOR,
  }[pool.provider];
  return key && Object.hasOwn(commands, key) ? commands[key] : undefined;
}
