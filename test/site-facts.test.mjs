// What the website and the README state about pgs has to follow the code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.mjs';
import { SETUP_LINES } from '../src/setup.mjs';
import { SKILL_TARGETS } from '../src/skill.mjs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const words = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
const HTML = read('site/index.html');
const PAGE = words(HTML);
const FOOTER = /<footer>[^]*?<\/footer>/.exec(HTML)[0];
/** Who is behind each built-in probe. A new probe needs a line here and a name in both disclaimers. */
const OWNERS = { claude: 'Anthropic', codex: 'OpenAI', deepseek: 'DeepSeek', openrouter: 'OpenRouter', copilot: 'GitHub', gemini: 'Google', cursor: 'Cursor' };

test('both disclaimers name the company behind every built-in probe', () => {
  assert.deepEqual(Object.keys(OWNERS).sort(), Object.keys(DEFAULT_CONFIG.probes).sort());
  const site = /Not affiliated with [^<]+/.exec(FOOTER)[0];
  const readme = /It is not affiliated with[^.]+\./.exec(read('README.md'))[0];
  for (const name of Object.values(OWNERS)) {
    assert.ok(site.includes(name), `website: ${name}`);
    assert.ok(readme.includes(name), `README: ${name}`);
  }
});

test('the footer links to the code, the npm package and the latest release', () => {
  const repo = `https://github.com/${/github\.com\/(.+?)\.git/.exec(read('package.json'))[1]}`;
  const links = [...FOOTER.matchAll(/<a href="(https:[^"]+)"/g)].map(([, url]) => url);
  assert.deepEqual(links, [repo, `https://www.npmjs.com/package/${JSON.parse(read('package.json')).name}`, `${repo}/releases/latest`]);
});

test('the website names the config file, the skill targets and what is kept on disk', () => {
  // The one in your home folder: with a file in the project, exec also asks for --trust-project-config.
  const file = /you declare in (\S+\.json)\./.exec(PAGE)?.[1];
  assert.ok(file && SETUP_LINES.some((line) => line.endsWith(`declare your own pools in ${file}`)), file);
  for (const target of Object.keys(SKILL_TARGETS)) assert.ok(PAGE.includes(`--install ${target}`), target);
  assert.equal(DEFAULT_CONFIG.history, true, 'on by default, so the page has to say it');
  assert.match(PAGE, /On disk ?Quota readings[^.]*on your machine\. No task text\. "history": false in the config turns the readings off\./);
});

test('the website promises no more about billing than pgs can hold', () => {
  assert.doesNotMatch(PAGE, /stay untouched/);
  assert.match(PAGE, /pgs cannot see how a CLI bills you: an API key in your environment may make it charge per use\./);
});

test('the website shows the npm package as it is', () => {
  const { name, version, engines, bin, scripts, ...rest } = JSON.parse(read('package.json'));
  const block = /<div class="package" id="npm">[^]*?<\/dl>/.exec(HTML)[0];
  const text = words(block);
  // A release changes the version on the page too.
  assert.ok(text.includes(`Version${version} `), `the npm section has to show ${version}`);
  assert.ok(PAGE.includes(`On npm, version ${version} `), `the first screen has to show ${version}`);
  assert.ok(block.includes(`href="https://www.npmjs.com/package/${name}"`));
  assert.ok(text.includes(`Needs Node ${/\d+/.exec(engines.node)[0]} or newer.`));
  assert.ok(text.includes('no dependencies and runs no install scripts'));
  assert.deepEqual(Object.keys(rest).filter((key) => /^(optional|peer|bundled?)?dependencies$/i.test(key)), []);
  assert.deepEqual(Object.keys(scripts).filter((script) => /^(pre|post)?install$|^prepare$/.test(script)), []);
  for (const command of Object.keys(bin)) assert.ok(block.includes(`<code>${command}</code>`), command);
  // What is shown is what Copy copies, and the README has the same commands.
  const rows = [...block.matchAll(/<dt>(\w+)<\/dt><dd><code>(.+?)<\/code>\s*<button[^>]* data-copy-text="([^"]+)"/g)];
  assert.deepEqual(rows.map(([, label, shown]) => [label, words(shown)]), [
    ['Try', `npx ${name}@latest budget --demo`],
    ['Install', `npm install -g ${name}`],
    ['Check', 'pgs --version'],
    ['Update', `npm install -g ${name}@latest`],
    ['Remove', `npm uninstall -g ${name}`],
  ]);
  for (const [, label, shown, copied] of rows) {
    assert.equal(copied, words(shown), label);
    assert.ok(read('README.md').includes(`\`${copied}\``), label);
  }
});
