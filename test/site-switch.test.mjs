// The section on changing tools shows a pace line, a bar drawn to scale, a handoff
// and three options: each has to be what the CLI really prints, takes and does.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.mjs';
import { demoPools } from '../src/demo.mjs';
import { withEdits } from '../src/edits.mjs';
import { formatDuration } from '../src/model.mjs';
import { describePace, paceOf, paceWarnings } from '../src/pace.mjs';
import { env, git, repo, write } from './handoff-repo.mjs';
import { runCli } from './helpers.mjs';

const NOW = '2026-01-15T12:00:00.000Z';
const MINUTE = 60_000;
const read = (name) => readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
const SECTION = /<section id="switch"[^]*?<\/section>/.exec(read('index.html'))[0];
const plain = (html) => html.replace(/<\/?q>/g, '"').replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
/** The two commands on the page, as the arguments a shell would pass. */
const [HANDOFF, EXEC] = [...SECTION.matchAll(/<h3 class="prompt">pgs (.+?)<\/h3>/g)].map(([, html]) => plain(html).match(/"[^"]*"|\S+/g).map((word) => word.replaceAll('"', '')));

/** The folder of the example. */
function sampleFolder(t) {
  const before = 'export function logout() {\n  session.end();\n}\n';
  const cwd = repo(t, { 'src/auth.js': before, 'test/login.test.js': 'x\n' });
  git(cwd, 'switch', '-q', '-c', 'fix-logout');
  write(cwd, 'src/auth.js', before.replace('end();\n', 'end();\n  cookies.clear("sid");\n'));
  write(cwd, '.env', 'x\n');
  write(cwd, 'test/logout.test.js', 'x\n');
  return cwd;
}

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

test('the handoff on the page is the real output for such a folder, with lines left out', async (t) => {
  const cwd = sampleFolder(t);
  const { code, stdout, stderr } = await runCli(HANDOFF, { cwd, home: cwd, env });
  assert.equal(code, 0, stderr);
  const shown = plain(/<pre[^>]*>([^]*?)<\/pre>/.exec(SECTION)[1].replace('</ins>', '\n')).split('\n').filter(Boolean);
  assert.ok(shown.length > 8 && shown.some((line) => line.includes('.env')), 'also a file that is listed by name only');
  const printed = stdout.split('\n');
  for (const line of shown) {
    const at = printed.indexOf(line);
    assert.notEqual(at, -1, `not printed, or not in this order: ${line}`);
    printed.splice(0, at + 1);
  }
});

test('the exec command on the page does what the list below it says', async (t) => {
  const options = EXEC.filter((word) => word.startsWith('--'));
  assert.deepEqual([...SECTION.matchAll(/<dt>(.+?)<\/dt>/g)].map(([, name]) => name), options);
  const cwd = sampleFolder(t);
  const run = (args) => runCli([...args, '--demo', '--show-task'], { cwd, home: cwd, env });
  const all = await run(EXEC);
  assert.equal(all.code, 0, all.stderr);
  const command = all.stdout.split('\n').find((line) => line.startsWith('Run '));
  assert.match(command, /## State of the folder/);
  assert.doesNotMatch(command, /## Diff|cookies\.clear/, 'without the diff');
  assert.match(command, /--permission-mode acceptEdits/);
  assert.match(all.stdout, /--yes is ignored with --demo/);
  const none = await run(EXEC.filter((word) => !options.includes(word)));
  assert.match(none.stdout, /dry run: nothing executed \(pass --yes to run\)/);
  assert.doesNotMatch(none.stdout, /acceptEdits|State of the folder/);
});

test('the tools and the hours named on the page are those in the code', () => {
  const tools = /Works with ([^.]+)\./.exec(SECTION)[1].toLowerCase().split(/, | and /);
  const editable = Object.values(DEFAULT_CONFIG.commands).filter((command) => withEdits({ id: 'p', command }, {}) !== command);
  assert.ok(editable.length > 0);
  assert.deepEqual([...new Set(editable.map((command) => command.split(' ')[0]))].sort(), tools.sort());

  const hours = Number(/would be full within (\d+) hours/.exec(SECTION)[1]);
  const warned = (ms) => {
    const at = (offset) => new Date(Date.parse(NOW) + offset).toISOString();
    const pace = { gained: 10, elapsedMs: MINUTE, basis: 'recent', fullAt: at(ms) };
    return paceWarnings({ meters: [{ window: 'P7D', usedPercent: 50, resetsAt: at(99 * 60 * MINUTE), pace }] }, NOW).length;
  };
  assert.deepEqual([warned(hours * 60 * MINUTE), warned(hours * 60 * MINUTE + 1)], [1, 0]);
});
