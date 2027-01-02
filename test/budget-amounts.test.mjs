import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBudget, WIDTH } from '../src/render.mjs';
import { NOW, DAY, at, pool } from './helpers.mjs';

const MONTH = { window: 'P1M', usedPercent: 30, resetsAt: at(29 * DAY) };

/** METER and LEFT as the table shows them for the first of `meters`. */
function cells(...meters) {
  const text = renderBudget([pool('big', { meters: meters.map((m) => ({ id: 'balance', label: 'Balance', ...m })) })], { now: NOW });
  const lines = text.split('\n');
  for (const line of lines) assert.ok([...line].length <= WIDTH, line);
  return { meter: lines[3].slice(21, 28).trim(), left: lines[3].slice(44, 53).trim(), status: lines[3].slice(71) };
}

test('an amount that fits keeps its unit and decimals', () => {
  assert.equal(cells({ remaining: 80, unit: 'USD' }).left, '$80.00');
  assert.equal(cells({ remaining: 1234.56, unit: 'USD' }).left, '$1,234.56');
  assert.equal(cells({ remaining: 1, unit: 'requests', ...MONTH }).left, '1 request');
});

test('digits are never cut off: unit, decimals, then a compact number', () => {
  assert.equal(cells({ remaining: 210, unit: 'requests', ...MONTH }).left, '210');
  assert.equal(cells({ remaining: 12345.67, unit: 'USD' }).left, '$12,345');
  assert.equal(cells({ remaining: 1234.56, unit: 'CNY' }).left, 'CN¥1,234');
  assert.equal(cells({ remaining: 1234567.89, unit: 'credits' }).left, '1,234,567');
  assert.equal(cells({ remaining: 1234567, unit: 'JPY' }).left, '¥1.2M');
});

test('a shortened balance is rounded down', () => {
  assert.equal(cells({ remaining: 99999.99, unit: 'USD' }).left, '$99,999');
  assert.equal(cells({ remaining: 1999999.99, unit: 'USD' }).left, '$1.9M');
  assert.equal(cells({ remaining: -12345.67, unit: 'USD' }).left, '-$12,346');
});

test('the only meter of a pool names its unit, several keep their windows', () => {
  const credits = { remaining: 1043.27, unit: 'credits', ...MONTH };
  const only = cells(credits);
  assert.deepEqual([only.meter, only.left, only.status], ['credits', '1,043.27', 'CALM']);
  const first = cells(credits, { id: 'weekly', window: 'P7D', usedPercent: 10 });
  assert.deepEqual([first.meter, first.left], ['1mo', '1,043.27']);
});
