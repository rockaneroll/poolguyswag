// The section on changing tools prints an example of the pace line and draws
// it to scale: both have to follow from the sample pools and the real wording.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { demoPools } from '../src/demo.mjs';
import { formatDuration } from '../src/model.mjs';
import { describePace, paceOf } from '../src/pace.mjs';

const NOW = '2026-01-15T12:00:00.000Z';
const MINUTE = 60_000;
const read = (name) => readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');

test('the pace line on the page is what the CLI says about the sample plan', () => {
  const shown = /<p class="pace-line">([^<]+)<\/p>/.exec(read('index.html'))?.[1];
  const pool = demoPools(NOW).find(({ id }) => id === 'claude-plan');
  const meter = pool.meters.find(({ window }) => window === 'PT5H');
  const at = Date.parse(NOW);
  const earlier = { at: at - 12 * MINUTE, used: meter.usedPercent - 39, reset: Date.parse(meter.resetsAt) };
  const pace = paceOf(meter, [earlier], NOW);
  assert.equal(shown, `${pool.label}, ${describePace({ ...meter, pace }, NOW)}`);

  // Whole minutes, as the line prints them: the sample pools carry 30 seconds of slack.
  const toReset = Math.floor((Date.parse(meter.resetsAt) - at) / MINUTE);
  const toFull = Math.floor((Date.parse(pace.fullAt) - at) / MINUTE);
  const page = read('index.html');
  assert.ok(page.includes(`<b>${toFull}m</b>`), 'the white part says how long the plan lasts');
  assert.ok(page.includes(`<b>${formatDuration((toReset - toFull) * MINUTE)} dry</b>`), 'the rest says how long there is nothing');
  const styles = read('styles.css');
  assert.ok(styles.includes(`calc(100% * ${toFull} / ${toReset})`), 'the white part of the bar is drawn to scale');
  assert.ok(styles.includes(`* ${toFull} / ${toReset} - var(--edge))`), 'the label below it stands at its end');
});
