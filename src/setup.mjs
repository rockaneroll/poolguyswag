/**
 * First-run guidance: detect that nothing is set up and say how to start.
 */

/**
 * Whether every pool was skipped by its probe (nothing installed or configured).
 * @param {Array<{probe?: {skipped?: unknown}}>} pools
 * @returns {boolean} true when pools is a non-empty array of skipped pools
 */
export function needsSetup(pools) {
  if (!Array.isArray(pools) || pools.length === 0) return false;
  return pools.every((pool) => Boolean(pool?.probe?.skipped));
}

/**
 * Footer lines shown by budget when nothing is set up.
 * @type {ReadonlyArray<string>}
 */
export const SETUP_LINES = Object.freeze([
  'Nothing is set up yet. To get started:',
  '  • install the claude or codex CLI, or set DEEPSEEK_API_KEY (pay as you go: plan and exec need --allow-payg)',
  '  • or declare your own pools in ~/.config/poolguyswag/config.json',
  '  • see it with sample data: poolguyswag budget --demo',
]);

/**
 * One-line advice used by plan when nothing is set up.
 * @type {string}
 */
export const SETUP_ADVICE = 'nothing is set up yet: install the claude or codex CLI, set DEEPSEEK_API_KEY (pay as you go: plan and exec need --allow-payg), or declare a pool in ~/.config/poolguyswag/config.json (try it with sample data: --demo)';
