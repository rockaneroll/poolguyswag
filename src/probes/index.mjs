/**
 * Probe orchestration: collect every pool we can see, in display order.
 *
 * All side effects go through `deps` (spawn, fetch, env, now, which), so tests
 * and `--demo` never touch a real CLI or the network. Probes run in parallel,
 * each under a timeout; one failing never takes the others down.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { DEFAULT_CONFIG, DEFAULT_PROBE_TIMEOUT_MS } from '../config.mjs';
import { demoPools } from '../demo.mjs';
import { sanitizeError, secretsFromEnv } from '../redact.mjs';
import { probeClaude } from './claude.mjs';
import { probeCodex } from './codex.mjs';
import { POOL_DEFS, commandFor, failedPool } from './common.mjs';
import { probeCopilot } from './copilot.mjs';
import { probeCursor } from './cursor.mjs';
import { probeDeepseek } from './deepseek.mjs';
import { probeGemini } from './gemini.mjs';
import { manualPools } from './manual.mjs';
import { probeOpenRouter } from './openrouter.mjs';
import { which, withTimeout } from './proc.mjs';

export { parseClaudeUsage } from './claude.mjs';
export { mapCodexRateLimits } from './codex.mjs';
export { mapCopilotUser } from './copilot.mjs';
export { mapDeepseekBalance } from './deepseek.mjs';
export { manualPools } from './manual.mjs';
export { mapOpenRouterKey } from './openrouter.mjs';
export { which } from './proc.mjs';

/** Live probes in display order. `fallback` describes the pool shown if one crashes. */
const PROBES = Object.freeze([
  { key: 'claude', run: probeClaude, fallback: POOL_DEFS.claudePlan },
  { key: 'codex', run: probeCodex, fallback: POOL_DEFS.codex },
  { key: 'deepseek', run: probeDeepseek, fallback: POOL_DEFS.deepseek },
  { key: 'openrouter', run: probeOpenRouter, fallback: POOL_DEFS.openrouter },
  { key: 'copilot', run: probeCopilot, fallback: POOL_DEFS.copilot },
  { key: 'gemini', run: probeGemini, fallback: POOL_DEFS.gemini },
  { key: 'cursor', run: probeCursor, fallback: POOL_DEFS.cursor },
]);

/** Extra time the outer safety net waits beyond a probe's own timeout. */
const BACKSTOP_MS = 2_000;

/**
 * Fill in real implementations for whatever the caller did not inject.
 * @param {{ spawn?: Function, fetch?: Function, env?: object, now?: (() => Date)|Date|number|string,
 *           which?: (name: string) => string|null|Promise<string|null>, timeoutMs?: number,
 *           claudeLimits?: (now: Date) => object|null, claudeToken?: () => object|null,
 *           trackPace?: (pools: object[], now: Date) => object[] }} [deps]
 */
export function resolveDeps(deps = {}) {
  const env = deps.env ?? process.env;
  const fixedNow = deps.now;
  return {
    spawn: deps.spawn ?? nodeSpawn,
    fetch: deps.fetch ?? ((...args) => globalThis.fetch(...args)),
    env,
    now: typeof fixedNow === 'function' ? fixedNow : () => (fixedNow === undefined ? new Date() : new Date(fixedNow)),
    which: deps.which ?? ((name) => which(name, { env })),
    timeoutMs: deps.timeoutMs,
    signal: deps.signal,
    claudeLimits: deps.claudeLimits,
    claudeToken: deps.claudeToken,
    trackPace: deps.trackPace,
  };
}

async function probeAll(config, deps) {
  const timeoutMs = deps.timeoutMs ?? config.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const enabled = PROBES.filter((probe) => config.probes?.[probe.key] !== false);
  const settled = await Promise.allSettled(
    enabled.map((probe) =>
      withTimeout(
        Promise.resolve().then(() => probe.run({ deps, config, timeoutMs })),
        timeoutMs + BACKSTOP_MS,
        `${probe.key} probe`,
      ),
    ),
  );

  const secrets = secretsFromEnv(deps.env);
  const live = settled.flatMap((result, index) => {
    if (result.status === 'fulfilled' && Array.isArray(result.value)) return result.value;
    // Probes catch their own errors; this is the last line of defence.
    const reason = result.status === 'rejected' ? result.reason : 'probe returned no pools';
    return [failedPool(enabled[index].fallback, sanitizeError(reason, { secrets }), deps.now())];
  });
  return [...live, ...manualPools(config, deps.now())];
}

/** Drop duplicate ids (first wins) and attach each pool's command template. */
function finalize(pools, config) {
  const seen = new Set();
  const out = [];
  for (const pool of pools) {
    if (seen.has(pool.id)) continue;
    seen.add(pool.id);
    const command = commandFor(pool, config.commands);
    out.push(command && !pool.command ? { ...pool, command } : pool);
  }
  return out;
}

/**
 * Collect all pools: live probes (Claude, Codex, DeepSeek) followed by the
 * manual pools from config. Never rejects because a probe failed.
 *
 * @param {{ config?: object, demo?: boolean, deps?: Parameters<typeof resolveDeps>[0] }} [options]
 *        `demo: true` returns the built-in fixture set and probes nothing.
 * @returns {Promise<import('../model.mjs').Pool[]>}
 */
export async function collectPools({ config = DEFAULT_CONFIG, demo = false, deps = {} } = {}) {
  const resolved = resolveDeps(deps);
  if (demo) return finalize(demoPools(resolved.now()), config);
  const pools = finalize(await probeAll(config, resolved), config);
  return config.history === false || !resolved.trackPace ? pools : resolved.trackPace(pools, resolved.now());
}
