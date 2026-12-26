// The short README and the reference pages in docs/: the links between them work,
// and what the README sums up is what the code does.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_PROBE_TIMEOUT_MS } from '../src/config.mjs';
import { COMMAND_HELP } from '../src/help.mjs';
import { DEFAULT_THRESHOLDS } from '../src/model.mjs';
import { DEEPSEEK_KEY_ENV } from '../src/probes/deepseek.mjs';
import { OPENROUTER_KEY_ENV } from '../src/probes/openrouter.mjs';
import { ROOT } from './helpers.mjs';

const BLOB = 'https://github.com/rockaneroll/poolguyswag/blob/main/';
const read = (name) => readFileSync(join(ROOT, name), 'utf8');
const PAGES = readdirSync(join(ROOT, 'docs')).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`);
const prose = (page) => read(page).replace(/^```[^]*?^```/gm, '');
/** The anchors GitHub gives the headings of a page. */
const anchors = (page) => [...prose(page).matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-'));

test('every link between the README and the docs leads to a page and a heading', () => {
  assert.ok(PAGES.length >= 6);
  for (const page of ['README.md', ...PAGES]) {
    const links = [...prose(page).matchAll(/\]\(([^)\s]+)\)/g)].map(([, link]) => link).filter((link) => link.startsWith(BLOB) || !/^https?:/.test(link));
    assert.ok(links.length > 0, page);
    for (const link of links) {
      const [path, anchor] = link.replace(BLOB, '/').split('#');
      const target = path === '' ? page : path.startsWith('/') ? path.slice(1) : join(dirname(page), path);
      assert.ok(existsSync(join(ROOT, target)), `${page}: ${link}`);
      if (anchor) assert.ok(anchors(target).includes(anchor), `${page}: ${link}`);
    }
  }
});

test('the README links to every page, and to files outside the package by full address', () => {
  const readme = read('README.md');
  for (const page of PAGES) assert.ok(readme.includes(`(${BLOB}${page})`), page);
  const shipped = JSON.parse(read('package.json')).files;
  for (const [, link] of readme.matchAll(/\]\((?!https?:|#)([^)\s]+)\)/g)) assert.ok(shipped.includes(link), link);
});

test('the README stays short, lists every command and gives the real limits', () => {
  const readme = read('README.md');
  assert.ok(readme.split('\n').length <= 220, 'details belong in docs/');
  assert.deepEqual([...readme.matchAll(/^\| `pgs (\w+)/gm)].map(([, name]) => name).sort(), Object.keys(COMMAND_HELP).sort());
  const { warm, tight, shortWindowBlockHeavy, expiringWithinDays, minCreditBalance } = DEFAULT_THRESHOLDS;
  assert.ok(readme.includes(`\`TIGHT\` means ${tight}% used, ${shortWindowBlockHeavy}% of a window of 5 hours or less`));
  assert.ok(readme.includes(`avoids a 5-hour window that is ${shortWindowBlockHeavy}% used`));
  assert.ok(readme.includes(`Credits that expire within ${expiringWithinDays} days normally go first`));
  assert.ok(readme.includes(`lapse within ${expiringWithinDays} days`));
  const badges = read('docs/commands.md').replace(/\s+/g, ' ');
  for (const text of [`\`WARM\` (>= ${warm}% used)`, `\`TIGHT\` (>= ${tight}%, a window of 5 hours or less at >= ${shortWindowBlockHeavy}%, or a credit balance below ${minCreditBalance})`, `expires within ${expiringWithinDays} days`]) assert.ok(badges.includes(text), text);
  assert.ok(read('docs/providers.md').includes(`(${DEFAULT_PROBE_TIMEOUT_MS / 1000} s by default)`));
});

test('the README has a row for every provider, with the key it needs', () => {
  const table = /^## Providers$([^]*?)^## /m.exec(read('README.md'))[1].split('\n').filter((line) => line.startsWith('| '));
  const row = (name) => table.find((line) => line.split('|')[1].toLowerCase().includes(name)) ?? assert.fail(name);
  for (const name of Object.keys(DEFAULT_CONFIG.probes)) row(name);
  assert.ok(row('deepseek').includes(`\`${DEEPSEEK_KEY_ENV}\``));
  assert.ok(row('openrouter').includes(`\`${OPENROUTER_KEY_ENV}\``));
});
