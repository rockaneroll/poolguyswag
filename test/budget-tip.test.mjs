import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBudget, WIDTH } from '../src/render.mjs';
import { NOW, HOUR, DAY, pool, meter, claudePlan, codex, credits, runCli } from './helpers.mjs';

function tip(pools, options) {
  return renderBudget(pools, { now: NOW, ...options }).trimEnd().split('\n').at(-1);
}

test('the first pool back is determined by its last exhausted window', () => {
  const both = claudePlan(100, 100);
  assert.equal(tip([both]), 'All usable pools exhausted. Claude plan has room in 3d');
  assert.equal(tip([both, codex(100)]), 'All usable pools exhausted. Codex has room in 3h 40m');
});

test('budget --pool reports exhaustion only for the selected pool', async () => {
  const deps = { trackPace: () => [claudePlan(100), codex()] };
  const { code, stdout } = await runCli(['budget', '--pool', 'claude-plan'], { deps });
  assert.equal(code, 0);
  assert.equal(stdout.trimEnd().split('\n').at(-1), 'Claude plan is exhausted. Room in 1h 12m');
});

test('budget --pool names an empty balance without guessing a reset', async () => {
  const deps = { trackPace: () => [credits('Voucher', 0), codex()] };
  const { code, stdout } = await runCli(['budget', '--pool=Voucher'], { deps });
  assert.equal(code, 0);
  assert.equal(stdout.trimEnd().split('\n').at(-1), 'Voucher is exhausted. No reset time');
});

test('a missing or stale reset never turns into a guess', () => {
  const unknown = pool('Manual', { meters: [meter('day', 'P1D', 100, HOUR), meter('week', 'P7D', 100)] });
  assert.equal(tip([unknown]), 'All usable pools exhausted. No reset time for Manual');
  assert.equal(tip([unknown, codex(100)]), 'All usable pools exhausted. Codex has room in 3h 40m');
  const stale = pool('Stale', { meters: [meter('day', 'P1D', 100, -HOUR)] });
  assert.equal(tip([stale]), 'All usable pools exhausted. No reset time for Stale');
});

test('a tight pool uses the window that triggered its badge', () => {
  assert.equal(tip([codex(), claudePlan(70)]), 'Claude plan is tight and resets in 1h 12m');
  assert.equal(tip([claudePlan(10, 86)]), 'Claude plan is tight and resets in 3d');
  const thresholds = { shortWindowBlockHeavy: 60 };
  assert.equal(tip([claudePlan(60)], { thresholds }), 'Claude plan is tight and resets in 1h 12m');
  assert.equal(tip([credits('Voucher', 1)]), 'Voucher is tight');
});

test('an expiring balance still takes priority over a tight pool', () => {
  assert.match(tip([codex(80), credits('Voucher', 20, DAY)]), /^Burn first: Voucher /);
});

test('locked pools never get a tip, and skipped or informational pools cannot run a task', () => {
  const reserve = { ...claudePlan(90), reserve: true };
  const paid = { ...codex(85), kind: 'payg' };
  const skipped = pool('Skipped', { probe: { skipped: 'not installed' } });
  const info = pool('Info', { canRun: [], state: 'available' });
  const unavailable = pool('Unavailable', { state: 'unavailable' });
  const pools = [reserve, paid, skipped, info, unavailable, credits('Voucher', 0)];
  assert.equal(tip(pools), 'All usable pools exhausted. No reset time for Voucher');
  assert.equal(tip(pools, { allowPayg: true }), 'Codex is tight and resets in 3h 40m');
  assert.match(tip([reserve, paid]), /^Next: /);
});

test('a pool with room or an unknown quota keeps the ordinary next step', () => {
  assert.match(tip([claudePlan(100), codex()]), /^Next: /);
  assert.match(tip([claudePlan(100), pool('Unknown')]), /^Next: /);
});

test('long masked labels stay escaped and leave space for the reset', () => {
  const mask = (pools) => pools.map(() => ({ label: 'Alias\n' + 'x'.repeat(WIDTH) }));
  const line = tip([claudePlan(100)], { mask });
  assert.match(line, /Alias\\nx+… has room in 1h 12m$/);
  assert.ok(line.length <= WIDTH);
});
