
/**
 * "How much quota you waste" calculator.
 *
 * Pure and DOM-free: plan prices and the share of each plan you actually use
 * go in, the money left on the table comes out. Money is computed in whole
 * cents, so every returned amount is exact to the cent and the totals always
 * match the rows.
 */

/** Upper bound for a plan's monthly price, in USD. */
export const MAX_MONTHLY_USD = 10000;
const MAX_PERCENT = 100;
const MONTHS_PER_YEAR = 12;
const CENTS_PER_USD = 100;

/** Decimal places kept for the wasted share (a 0..1 fraction). */
const SHARE_PRECISION = 10_000;

/**
 * @typedef {object} WastePlan
 * @property {string} name Display name of the plan or credit grant.
 * @property {number} monthlyUsd What it costs per month, in USD (0..10000).
 * @property {number} usedPercent Average share of it actually used (0..100).
 */

/**
 * @typedef {object} WasteRow
 * @property {string} name
 * @property {number} monthlyUsd Clamped, rounded to cents.
 * @property {number} usedPercent Clamped to 0..100.
 * @property {number} wastedUsd Unused part of monthlyUsd, rounded to cents.
 */

/**
 * @typedef {object} WasteEstimate
 * @property {WasteRow[]} rows One row per input plan, in input order.
 * @property {number} monthlyWasted Sum of the rows' wastedUsd.
 * @property {number} yearlyWasted Exactly 12 times monthlyWasted.
 * @property {number} monthlyTotal Sum of the rows' monthlyUsd.
 * @property {number} wastedShare monthlyWasted / monthlyTotal as a 0..1 fraction (0 when the total is 0).
 */

/**
 * Starting values of the calculator.
 * @type {ReadonlyArray<Readonly<WastePlan>>}
 */
export const DEFAULT_PLANS = Object.freeze([
  Object.freeze({ name: 'Claude plan', monthlyUsd: 100, usedPercent: 55 }),
  Object.freeze({ name: 'Codex plan', monthlyUsd: 20, usedPercent: 40 }),
  Object.freeze({ name: 'API credits', monthlyUsd: 100, usedPercent: 60 }),
]);

const USD_FORMAT = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/**
 * Finite number from a number or a numeric string (form fields hand over
 * strings); anything else, including NaN and Infinity, is 0.
 */
function toNumber(value) {
  let number = Number.NaN;
  if (typeof value === 'number') number = value;
  if (typeof value === 'string' && value.trim() !== '') number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** Number within [min, max]; non-numbers count as 0 before clamping. */
function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, toNumber(value)));
}

const toCents = (usd) => Math.round(usd * CENTS_PER_USD);
const fromCents = (cents) => cents / CENTS_PER_USD;

/** Number(raw), with anything non-finite (or not convertible) counted as 0. */
function toFinite(raw) {
  const number = typeof raw === 'symbol' ? Number.NaN : Number(raw);
  return Number.isFinite(number) ? number : 0;
}

/**
 * Normalizes a monthly price typed into a form field.
 * Non-finite input is 0; the result is clamped to 0..MAX_MONTHLY_USD and
 * rounded to cents.
 * @param {unknown} raw
 * @returns {number}
 */
export function normalizeMonthlyInput(raw) {
  const clamped = Math.min(MAX_MONTHLY_USD, Math.max(0, toFinite(raw)));
  return fromCents(toCents(clamped));
}

/**
 * Normalizes a "share used" value from a form field.
 * Non-finite input is 0; the result is clamped to 0..100 and rounded to a
 * whole percent.
 * @param {unknown} raw
 * @returns {number}
 */
export function normalizeUsedInput(raw) {
  return Math.round(Math.min(MAX_PERCENT, Math.max(0, toFinite(raw))));
}

/** Trimmed name, or a numbered placeholder when the name is missing. */
function cleanName(value, index) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return `Plan ${index + 1}`;
}

/**
 * Estimates how much paid-for quota goes unused.
 *
 * Each plan wastes `monthlyUsd * (100 - usedPercent) / 100`. Input is clamped
 * (monthlyUsd 0..10000, usedPercent 0..100), non-numbers count as 0 and the
 * input is never mutated.
 * @param {{ plans?: Partial<WastePlan>[] }} [input]
 * @returns {WasteEstimate}
 */
export function estimateWaste(input) {
  const plans = Array.isArray(input?.plans) ? input.plans : [];
  let totalCents = 0;
  let wastedCents = 0;

  const rows = plans.map((plan, index) => {
    const source = plan !== null && typeof plan === 'object' ? plan : {};
    // toNumber first: only numbers and numeric strings count here.
    const monthlyCents = toCents(normalizeMonthlyInput(toNumber(source.monthlyUsd)));
    // Not normalizeUsedInput: the estimate keeps fractional percentages.
    const usedPercent = clampNumber(source.usedPercent, 0, MAX_PERCENT);
    const rowWastedCents = Math.round((monthlyCents * (MAX_PERCENT - usedPercent)) / MAX_PERCENT);

    totalCents += monthlyCents;
    wastedCents += rowWastedCents;

    return {
      name: cleanName(source.name, index),
      monthlyUsd: fromCents(monthlyCents),
      usedPercent,
      wastedUsd: fromCents(rowWastedCents),
    };
  });

  const share = totalCents > 0 ? wastedCents / totalCents : 0;

  return {
    rows,
    monthlyWasted: fromCents(wastedCents),
    yearlyWasted: fromCents(wastedCents * MONTHS_PER_YEAR),
    monthlyTotal: fromCents(totalCents),
    wastedShare: Math.round(share * SHARE_PRECISION) / SHARE_PRECISION,
  };
}

/**
 * Formats an amount as US dollars, e.g. 1234.56 -> "$1,234.56".
 * Non-numbers format as "$0.00".
 * @param {number} n
 * @returns {string}
 */
export function formatUsd(n) {
  const cents = toCents(toNumber(n));
  // Avoid "-$0.00" for negative zero and amounts that round to zero.
  return USD_FORMAT.format(cents === 0 ? 0 : fromCents(cents));
}
