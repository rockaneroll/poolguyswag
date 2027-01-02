/**
 * Claude Code subscription probe.
 *
 * Runs `claude -p /usage --output-format json --no-session-persistence`: a
 * local slash command, so it costs zero model tokens. The JSON's `.result` is
 * prose such as:
 *
 *   Current session: 5% used · resets 3pm (America/New_York)
 *   Current week (all models): 36% used · resets Dec 14, 7am (America/New_York)
 *   Current week (Fable): 90% used · resets Dec 14, 6:59am (America/New_York)
 *
 * Newer CLIs print a progress segment before the reset time. It is accepted
 * and ignored; nothing is derived from it:
 *
 *   Current session: 100% used · 4h 25m of 5h · resets Dec 13, 5:50am (America/New_York)
 *   Current week (all models): 70% used · day 6 of 7 · resets Dec 14, 7am (America/New_York)
 *
 * That text is not a stable schema. Whatever does not match is reported as
 * "unrecognized /usage output" instead of being guessed at. Output with only a
 * session cost summary ("Estimated cost: …") gets its own message. In both
 * cases the limits Claude Code last reported to `pgs statusline` are used when
 * there are any, marked as `source: "reported"` with their age.
 *
 * Mapping (per the ACP Claude Code mapping):
 *   session            -> pool "claude-plan", meter "five_hour" (PT5H)
 *   week (all models)  -> pool "claude-plan", meter "seven_day" (P7D)
 *   week (<Model>)     -> its own pool "claude-<model>-weekly", meter "seven_day"
 */
import { SKIPPED, durationToMs, formatDuration, slugify, windowLabel } from '../model.mjs';
import { CLAUDE_BASE_URL, CLAUDE_TOKEN, offPlanText } from '../claude-token.mjs';
import { sanitizeError, secretsFromEnv } from '../redact.mjs';
import { CLAUDE_USAGE_URL, POOL_DEFS, failedPool, makePool, skippedPool } from './common.mjs';
import { runCommand } from './proc.mjs';
import { resolveReset } from './reset-time.mjs';

export const CLAUDE_BIN = 'claude';
export const CLAUDE_USAGE_ARGS = Object.freeze(['-p', '/usage', '--output-format', 'json', '--no-session-persistence']);
/** Skips every settings file, so that /usage is asked with your own sign-in. Managed settings still apply. */
export const OWN_SIGN_IN_ARGS = Object.freeze(['--setting-sources=']);
export const UNRECOGNIZED_USAGE = 'unrecognized /usage output';
export const NO_PLAN_LIMITS = '/usage returned no plan limits, only session cost; check your sign-in with "claude auth status"';
export const NO_OWN_SIGN_IN = '/usage returned no plan limits; sign in to your plan without ANTHROPIC_AUTH_TOKEN, e.g. claude --setting-sources project auth login';

const SESSION_WINDOW = 'PT5H';
const WEEK_WINDOW = 'P7D';

// "<scope>: N% used[ · <progress>][ · resets <when>[ (<zone>)]]"
// The optional progress segment stays on the line, holds no bullet and never
// starts with "resets", so it cannot swallow the reset time.
const USAGE_LINE_RE =
  /^[ \t]*(Current session|Current week(?: \(([^)]+)\))?):\s*(\d+(?:\.\d+)?)% used(?:[ \t]*[·•][ \t]*(?!resets)[^\s·•][^·•\n]*?)?(?:\s*[·•]\s*resets\s+(.+?)\s*(?:\(([^)]+)\))?)?\s*$/gim;

const COST_SUMMARY_RE = /^[ \t]*Estimated cost:/im;
const WINDOW_LINE_RE = /^[ \t]*Current (?:session|week)\b/im;

function windowMeter(id, window, entry) {
  const meter = { id, label: windowLabel(window), window, usedPercent: entry.usedPercent };
  if (entry.resetsAt) meter.resetsAt = entry.resetsAt;
  else if (entry.resetsRaw) meter.resetsRaw = entry.resetsRaw;
  if (entry.readAt) meter.readAt = entry.readAt;
  return meter;
}

/**
 * Build the Claude pools from already-parsed usage numbers.
 * @param {{ session?: object, week?: object, models?: { model: string }[] }} usage
 *        Each entry: { usedPercent, resetsAt?, resetsRaw? }.
 * @param {Date|number|string} [now]
 * @param {{ label?: string, source?: string }} [options]  Label override for the plan pool.
 * @returns {import('../model.mjs').Pool[]}
 */
export function buildClaudePools(usage, now = new Date(), { label, source } = {}) {
  const meters = [];
  if (usage.session) meters.push(windowMeter('five_hour', SESSION_WINDOW, usage.session));
  if (usage.week) meters.push(windowMeter('seven_day', WEEK_WINDOW, usage.week));
  const planDef = label ? { ...POOL_DEFS.claudePlan, label } : POOL_DEFS.claudePlan;
  const pools = new Map([[planDef.id, makePool(planDef, { now, source, meters })]]);

  // A model with its own weekly window limits that model only. It is shown as
  // its own pool but is informational (canRun: []): tasks are routed to the plan.
  for (const { model, ...entry } of usage.models ?? []) {
    const def = {
      id: `claude-${slugify(model) || 'model'}-weekly`,
      label: `${model} weekly`,
      provider: 'claude',
      kind: 'subscription',
      canRun: [],
      url: CLAUDE_USAGE_URL,
    };
    if (!pools.has(def.id)) {
      pools.set(def.id, makePool(def, { now, source, meters: [windowMeter('seven_day', WEEK_WINDOW, entry)] }));
    }
  }
  return [...pools.values()];
}

/**
 * Pure parser for the /usage prose.
 * @param {string} text  The `.result` string of the CLI's JSON output.
 * @param {Date|number|string} [now]  Anchors relative prose like "resets 3pm".
 * @param {{ defaultTimeZone?: string }} [options]  Zone to assume when the prose names none.
 * @returns {import('../model.mjs').Pool[]} On unrecognized text: one failed "claude-plan" pool.
 */
export function parseClaudeUsage(text, now = new Date(), { defaultTimeZone } = {}) {
  const usage = { models: [] };
  for (const match of String(text ?? '').matchAll(USAGE_LINE_RE)) {
    const [, head, scope, percent, resetProse, zone] = match;
    const isSession = /^current session/i.test(head);
    const entry = { usedPercent: Number(percent) };
    if (resetProse) {
      const windowMs = durationToMs(isSession ? SESSION_WINDOW : WEEK_WINDOW);
      const resetsAt = resolveReset(resetProse, zone, now, { windowMs, defaultTimeZone });
      if (resetsAt) entry.resetsAt = resetsAt;
      else entry.resetsRaw = zone ? `${resetProse} (${zone})` : resetProse;
    }
    if (isSession) usage.session = entry;
    else if (!scope || /^all models$/i.test(scope.trim())) usage.week = entry;
    else usage.models.push({ model: scope.trim(), ...entry });
  }
  if (!usage.session && !usage.week && usage.models.length === 0) {
    const prose = String(text ?? '');
    const costOnly = COST_SUMMARY_RE.test(prose) && !WINDOW_LINE_RE.test(prose);
    const reason = costOnly ? NO_PLAN_LIMITS : UNRECOGNIZED_USAGE;
    return [failedPool(POOL_DEFS.claudePlan, reason, now)];
  }
  return buildClaudePools(usage, now);
}

/**
 * Pull the `.result` prose out of the CLI's stdout (`--output-format json`).
 * Tolerates leading noise lines and the array form of the output.
 * @throws {Error} when there is no JSON result, or the CLI reported an error.
 */
export function extractClaudeResult(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) throw new Error('claude printed no output');
  for (const candidate of [text, ...text.split(/\r?\n/).reverse()]) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    const message = Array.isArray(parsed) ? parsed.findLast((item) => item?.type === 'result') : parsed;
    if (typeof message?.result !== 'string') continue;
    if (message.is_error === true) throw new Error(`claude reported an error: ${message.result}`);
    return message.result;
  }
  throw new Error('claude did not return JSON with a "result" string');
}

/** The plan pool from the limits last reported to the status line, or null. */
function reportedPools(deps) {
  const now = deps.now();
  const limits = deps.claudeLimits?.(now);
  if (!limits) return null;
  const note = `/usage gave no plan limits; these were reported to the Claude Code status line ${formatDuration(now - limits.at)} ago`;
  return buildClaudePools(limits, limits.at, { source: 'reported' }).map((pool) => ({ ...pool, note }));
}

/**
 * Probe the Claude Code subscription. Never throws: every failure becomes a
 * pool with `probe.ok === false` and a short sanitized error.
 * @param {{ deps: { spawn: Function, env: object, now: () => Date, which: Function,
 *           claudeLimits?: (now: Date) => object|null, claudeToken?: () => object|null }, timeoutMs?: number }} context
 * @returns {Promise<import('../model.mjs').Pool[]>}
 */
export async function probeClaude({ deps, timeoutMs }) {
  const token = deps.claudeToken?.() ?? null;
  const pools = await readPlan({ deps, timeoutMs, token });
  if (!token || pools[0].probe.skipped) return pools;
  // The limits are the plan's, but a task given to claude would not use them.
  const offPlan = offPlanText(token);
  const [plan, ...rest] = pools;
  return [{ ...plan, offPlan, note: plan.note ?? offPlan }, ...rest];
}

async function readPlan({ deps, timeoutMs, token }) {
  const now = deps.now();
  try {
    if (!(await deps.which(CLAUDE_BIN))) {
      return [skippedPool(POOL_DEFS.claudePlan, SKIPPED.NOT_INSTALLED, now, 'claude CLI not found on PATH')];
    }
    // With ANTHROPIC_API_KEY set, claude bills the API and /usage no longer
    // describes the subscription, so the key is removed from the child's env.
    const { ANTHROPIC_API_KEY: _removed, ...env } = deps.env ?? {};
    // The same goes for a token that replaces the sign-in, and its address.
    if (token) for (const name of [CLAUDE_TOKEN, CLAUDE_BASE_URL]) delete env[name];
    const args = [...(token ? OWN_SIGN_IN_ARGS : []), ...CLAUDE_USAGE_ARGS];
    const { code, stdout, stderr } = await runCommand(CLAUDE_BIN, args, {
      spawn: deps.spawn,
      env,
      timeoutMs,
      signal: deps.signal,
    });
    if (!stdout.trim() && code !== 0) {
      const detail = stderr.trim().split(/\r?\n/).pop();
      throw new Error(`claude exited with code ${code}${detail ? `: ${detail}` : ''}`);
    }
    const pools = parseClaudeUsage(extractClaudeResult(stdout), deps.now());
    if (pools[0].probe.ok) return pools;
    const reported = reportedPools(deps);
    if (reported) return reported;
    return token && pools[0].probe.error === NO_PLAN_LIMITS ? [failedPool(POOL_DEFS.claudePlan, NO_OWN_SIGN_IN, now)] : pools;
  } catch (error) {
    const message = sanitizeError(error, { secrets: secretsFromEnv(deps.env) });
    return [failedPool(POOL_DEFS.claudePlan, message, now)];
  }
}
