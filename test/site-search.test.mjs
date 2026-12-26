// What search engines and assistants read about pgs: the head of the page, its
// structured data, sitemap.xml, robots.txt and llms.txt. All of it has to say
// the same as the visible page and the code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COMMAND_HELP } from '../src/help.mjs';
import { MCP_TOOLS } from '../src/mcp-tools.mjs';
import { DEFAULT_THRESHOLDS } from '../src/model.mjs';
import { DEEPSEEK_BALANCE_URL } from '../src/probes/deepseek.mjs';
import { OPENROUTER_KEY_URL } from '../src/probes/openrouter.mjs';
import { SKILL_TARGETS } from '../src/skill.mjs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const words = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const HTML = read('site/index.html');
const PACKAGE = JSON.parse(read('package.json'));
const NODE = /\d+/.exec(PACKAGE.engines.node)[0];
const REPO = /https:.+?(?=\.git$)/.exec(PACKAGE.repository.url)[0];
const NPM = `https://www.npmjs.com/package/${PACKAGE.name}`;
const LLMS = read('site/llms.txt');
const metas = (key) => [...HTML.matchAll(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`, 'g'))].map(([, text]) => text);
const DATA = [...HTML.matchAll(/<script type="application\/ld\+json">([^]*?)<\/script>/g)].flatMap(([, text]) => JSON.parse(text)['@graph']);
const only = (type) => {
  const found = DATA.filter((node) => node['@type'] === type);
  assert.equal(found.length, 1, type);
  return found[0];
};

test('title and description are the same everywhere and fit a search result', () => {
  const titles = [...HTML.matchAll(/<title>([^<]+)<\/title>/g)].map(([, text]) => text);
  assert.deepEqual([titles.length, metas('description').length], [1, 1]);
  const [title, description] = [titles[0], metas('description')[0]];
  assert.doesNotMatch(HTML, /noindex/i);
  assert.deepEqual([metas('og:title'), metas('twitter:title')], [[title], [title]]);
  assert.deepEqual([metas('og:description'), metas('twitter:description')], [[description], [description]]);
  assert.equal(only('SoftwareApplication').description, description);
  assert.ok(title.length <= 60, `title: ${title.length}`);
  assert.ok(description.length <= 155, `description: ${description.length}`);
});

test('there is one address for the page, and the sitemap lists only that', () => {
  const canonical = [...HTML.matchAll(/<link rel="canonical" href="([^"]+)">/g)].map(([, url]) => url);
  assert.deepEqual(canonical, [PACKAGE.homepage]);
  assert.deepEqual(metas('og:url'), canonical);
  assert.match(read('site/sitemap.xml'), /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">[^]+<\/urlset>\n$/);
  assert.deepEqual([...read('site/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url), canonical);
  const robots = read('site/robots.txt');
  assert.match(robots, /^User-agent: \*\nAllow: \/$/m);
  assert.doesNotMatch(robots, /^Disallow/im);
  assert.ok(robots.includes(`\nSitemap: ${PACKAGE.homepage}sitemap.xml\n`));
});

test('headings go down one level at a time, under a single h1', () => {
  const levels = [...HTML.matchAll(/<h([1-6])\b/g)].map(([, level]) => Number(level));
  assert.equal(levels[0], 1);
  assert.equal(levels.filter((level) => level === 1).length, 1);
  levels.forEach((level, i) => assert.ok(i === 0 || level <= levels[i - 1] + 1, `heading ${i + 1}: h${levels[i - 1]} then h${level}`));
});

test('the structured data describes the package as it is, without a rating', () => {
  const app = only('SoftwareApplication');
  assert.match(HTML, /<script type="application\/ld\+json">\s*\{\s*"@context": "https:\/\/schema\.org"/);
  assert.deepEqual([app.offers['@type'], Number(app.offers.price)], ['Offer', 0]);
  assert.equal(app.name, PACKAGE.name);
  assert.ok(Object.keys(PACKAGE.bin).includes(app.alternateName));
  assert.equal(app.url, PACKAGE.homepage);
  assert.equal(app.softwareVersion, PACKAGE.version);
  assert.equal(app.softwareRequirements, `Node.js ${NODE} or newer`);
  assert.equal(PACKAGE.license, 'Apache-2.0');
  assert.equal(app.license, 'https://www.apache.org/licenses/LICENSE-2.0');
  assert.deepEqual([app.downloadUrl, app.releaseNotes, app.sameAs], [NPM, `${REPO}/releases/latest`, [REPO, NPM]]);
  assert.ok(PACKAGE.author.includes(app.author.name) && PACKAGE.author.includes(app.author.url));
  assert.deepEqual(metas('og:image'), [app.image]);
  // The systems the tests run on, and no other.
  const systems = { 'macOS': 'macos-latest', 'Linux': 'ubuntu-latest', 'Windows': 'windows-latest' };
  const workflow = read('.github/workflows/test.yml');
  assert.deepEqual(app.operatingSystem.split(', '), Object.keys(systems).filter((name) => workflow.includes(systems[name])));
  assert.doesNotMatch(JSON.stringify(DATA), /"(?:aggregateRating|reviews?|ratingValue|ratingCount|reviewCount)"|"@type":"(?:Rating|AggregateRating|Review)"/, 'nobody has rated it');
});

test('the questions in the structured data are the ones on the page, word for word', () => {
  const block = /<div class="faq" id="faq">[^]*?\n {6}<\/div>/.exec(HTML)[0];
  const shown = [...block.matchAll(/<div class="qa"><h3>([^]*?)<\/h3>\s*<p>([^]*?)<\/p><\/div>/g)].map(([, q, a]) => [words(q), words(a)]);
  assert.ok(shown.length > 0);
  assert.equal(shown.length, block.match(/<h3/g).length);
  for (const q of only('FAQPage').mainEntity) assert.deepEqual([q['@type'], q.acceptedAnswer['@type']], ['Question', 'Answer']);
  assert.deepEqual(only('FAQPage').mainEntity.map((q) => [q.name, q.acceptedAnswer.text]), shown);
});

test('the answers and llms.txt follow the code', () => {
  const answers = only('FAQPage').mainEntity.map((q) => q.acceptedAnswer.text).join('\n');
  const { expiringWithinDays, shortWindowBlockHeavy } = DEFAULT_THRESHOLDS;
  const names = MCP_TOOLS.map((tool) => tool.name);
  const options = new Set([...Object.values(COMMAND_HELP).join('\n').matchAll(/--[a-z][a-z-]*[a-z]/g)].map(([flag]) => flag));
  for (const text of [answers, LLMS]) {
    assert.match(text, new RegExp(`expire within ${expiringWithinDays} days`));
    assert.match(text, new RegExp(`5-hour window that is ${shortWindowBlockHeavy}% used or more`));
    assert.match(text, new RegExp(`Node(?:\\.js)? ${NODE} or newer`));
    assert.deepEqual([...new Set(text.match(/\bpgs_\w+/g))].sort(), [...names].sort());
    assert.ok(text.includes('three tools') && names.length === 3);
    // Every command and option named exists.
    for (const [flag] of text.matchAll(/--[a-z][a-z-]*[a-z]/g)) assert.ok(options.has(flag), flag);
    for (const [, name] of text.matchAll(/(?:`pgs |\bpgs (?=\w+ --|exec\b|plan\b|budget\b|mcp\b))(\w+)/g)) assert.ok(Object.hasOwn(COMMAND_HELP, name), name);
  }
});

test('llms.txt has the usual form and states the package as it is', () => {
  assert.match(LLMS, /^# poolguyswag \(pgs\)\n\n> [^\n]+\n\n/);
  assert.equal(LLMS.match(/^# /gm).length, 1);
  // Prose sits under h3; an h2 opens a list of links and nothing else.
  const lists = LLMS.split(/^## .+$/m).slice(1);
  assert.equal(lists.length, 2);
  for (const list of lists) {
    for (const line of list.trim().split('\n')) assert.match(line, /^- \[[^\]]+\]\(https:[^)]+\): \S/);
  }
  assert.ok(LLMS.includes(`Version ${PACKAGE.version}. License ${PACKAGE.license}.`));
  assert.ok(HTML.includes('<link rel="describedby" type="text/plain" href="./llms.txt"'));
  // Every command is there, and none that does not exist.
  const listed = /^### Commands$([^]*?)(?=^#)/m.exec(LLMS)[1];
  assert.deepEqual([...listed.matchAll(/^- `pgs (\w+)/gm)].map(([, name]) => name).sort(), Object.keys(COMMAND_HELP).sort());
  for (const target of Object.keys(SKILL_TARGETS)) assert.ok(listed.includes(`--install ${target}`), target);
  // The hosts pgs asks itself, and links to nothing but the project.
  const hosts = LLMS.match(/`(?:[a-z0-9-]+\.)+[a-z]{2,}`/g).map((host) => host.slice(1, -1)).filter((name) => !/\.(?:json|md|mjs|txt)$/.test(name));
  assert.deepEqual(hosts, [DEEPSEEK_BALANCE_URL, OPENROUTER_KEY_URL].map((url) => new URL(url).host));
  for (const [, url] of LLMS.matchAll(/\]\((.+?)\)/g)) {
    const file = url.startsWith(`${REPO}/blob/main/`) && url.slice(`${REPO}/blob/main/`.length);
    if (file) assert.ok(read(file).length > 0, file);
    else assert.ok([REPO, NPM, PACKAGE.homepage].includes(url), url);
  }
});
