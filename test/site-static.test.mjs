
// Static checks on the landing page: structure, no external loads, no network
// or storage APIs, wording, and a CSP that matches the inline importmap.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { importmapHash } from '../site/tools/csp-hash.mjs';

const SITE = new URL('../site/', import.meta.url);
const SELF = 'https://rockaneroll.github.io/poolguyswag/';
const ANCHOR_OK = [
  /^https:\/\/github\.com\/rockaneroll\/poolguyswag(?:[/?#]|$)/,
  /^https:\/\/agentclientprotocol\.com(?:[/?#]|$)/,
  /^https:\/\/www\.npmjs\.com\/package\/poolguyswag$/,
];

/** @param {string} name path relative to site/ @returns {string} */
function read(name) {
  return readFileSync(new URL(name, SITE), 'utf8');
}

/** @returns {URL[]} every file under site/, recursively */
function siteFiles(dir = SITE) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return siteFiles(new URL(`${entry.name}/`, dir));
    return entry.isFile() ? [new URL(entry.name, dir)] : [];
  });
}

/** @param {URL} url @returns {string} path relative to site/ */
function nameOf(url) {
  return url.href.slice(SITE.href.length);
}

/** @param {string} attrs raw attribute text of one tag @param {string} name @returns {string | null} */
function attr(attrs, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return match ? (match[1] ?? match[2] ?? match[3]).trim() : null;
}

/** @param {string} url @returns {boolean} true for http(s) and protocol-relative URLs */
function isExternal(url) {
  return /^(?:https?:|\/\/)/i.test(url);
}

const NPX_PREFIX = 'npx poolguyswag ';
const NPX_LATEST = 'npx poolguyswag@latest ';
const COMMAND_PREFIXES = [NPX_PREFIX, NPX_LATEST, 'npm install -g poolguyswag && ', 'pgs '];
/** What the npm section says about the package itself, whole and to the letter. */
const PACKAGE_COMMANDS = new Set([
  'npm install -g poolguyswag', 'npm install -g poolguyswag@latest', 'npm uninstall -g poolguyswag', 'pgs --version',
]);
const SUBCOMMANDS = new Set(['budget', 'plan', 'exec', 'skill', 'help']);
const FLAGS = new Set([
  '--demo', '--json', '--acp', '--jsonrpc', '--type', '--complexity', '--show-task',
  '--yes', '--dry-run', '--install', '--print', '--pool', '--allow-reserve',
]);
const TAG_RE = /<\/?[a-z][a-z0-9-]*\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const INSTALL_COMMAND = 'npx poolguyswag budget --demo';
/** A non-blank quoted task at the very start of a subcommand's arguments. */
const QUOTED_TASK_RE = /^(?:"[^"]*\S[^"]*"|'[^']*\S[^']*')(?=\s|$)/;
/** The only argument forms "skill" accepts, at the very start of its arguments. */
const SKILL_ARGS_RE = /^(?:--install\s+(?:claude|codex)|--print)(?=\s|$)/;

/** @param {string} text @returns {string} text with the common HTML entities decoded */
function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** @param {string} text @returns {string} text with runs of whitespace collapsed */
function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** @param {string} html @returns {string} visible text: no comments or tags, entities decoded */
function textOf(html) {
  return collapse(decodeEntities(html.replace(/<!--[\s\S]*?-->/g, '').replace(TAG_RE, '')));
}

/** @param {string} html @returns {string[]} decoded value of every data-copy-text attribute */
function copyTexts(html) {
  const values = [];
  const tags = html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<[a-z][a-z0-9-]*\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi);
  for (const [, attrs] of tags) {
    const value = attr(attrs, 'data-copy-text');
    if (value !== null) values.push(collapse(decodeEntities(value)));
  }
  return values;
}

/**
 * Problems with one copyable command line: unknown prefix, subcommand or flag,
 * plan/exec without a quoted task right after the subcommand, skill without
 * --install claude|codex or --print, and --jsonrpc without --acp.
 * @param {string} command
 * @returns {string[]}
 */
function commandProblems(command) {
  const problems = [];
  if (PACKAGE_COMMANDS.has(command)) return problems;
  if (!COMMAND_PREFIXES.some((prefix) => command.startsWith(prefix))) {
    problems.push(`"${command}" does not start with an allowed prefix`);
  }
  for (const segment of command.split('&&').map((part) => part.trim())) {
    const prefix = [NPX_PREFIX, NPX_LATEST, 'pgs '].find((candidate) => segment.startsWith(candidate));
    if (!prefix) continue;
    const body = segment.slice(prefix.length).trim();
    const [subcommand = ''] = body.split(/\s+/);
    let args = body.slice(subcommand.length).trim();
    if (!SUBCOMMANDS.has(subcommand)) problems.push(`"${segment}": unknown subcommand "${subcommand}"`);
    if (subcommand === 'plan' || subcommand === 'exec') {
      const task = QUOTED_TASK_RE.exec(args);
      if (task) args = args.slice(task[0].length).trim();
      else problems.push(`"${segment}": ${subcommand} needs a quoted task right after the subcommand`);
    }
    if (subcommand === 'skill' && !SKILL_ARGS_RE.test(args)) {
      problems.push(`"${segment}": skill needs --install claude|codex or --print right after the subcommand`);
    }
    const flags = args
      .split(/\s+/)
      .filter((token) => token.startsWith('--'))
      .map((token) => token.split('=')[0]);
    for (const flag of flags) {
      if (!FLAGS.has(flag)) problems.push(`"${segment}": unknown flag "${flag}"`);
    }
    if (flags.includes('--jsonrpc') && !flags.includes('--acp')) {
      problems.push(`"${segment}": --jsonrpc needs --acp`);
    }
  }
  return problems;
}

test('index.html has every section, the install command and a copy button', () => {
  const html = read('index.html');
  for (const id of ['top', 'playground', 'waste', 'demo', 'install', 'trust', 'notify']) {
    const hits = html.match(new RegExp(`\\sid\\s*=\\s*["']${id}["']`, 'g')) ?? [];
    assert.equal(hits.length, 1, `exactly one element with id="${id}"`);
  }
  assert.ok(html.includes('npx poolguyswag'), 'install command is on the page');
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) ?? [];
  assert.ok(buttons.some((button) => /copy/i.test(button)), 'a copy button exists');

  // Every copyable command is a real pgs invocation.
  const copies = copyTexts(html);
  assert.ok(copies.length > 0, 'the page has data-copy-text commands');
  const installCmd = /<code\b[^>]*\bid\s*=\s*["']install-cmd["'][^>]*>([\s\S]*?)<\/code>/i.exec(html);
  assert.ok(installCmd, '#install-cmd exists');
  const problems = [...copies, textOf(installCmd[1])].flatMap(commandProblems);
  assert.deepEqual(problems, []);

  // Each install tab shows the command its copy button copies.
  const install = /<section\b[^>]*\bid\s*=\s*["']install["'][^>]*>([\s\S]*?)<\/section>/i.exec(html);
  assert.ok(install, 'the #install section exists');
  const panels = install[1].split(/(?=<[a-z][a-z0-9-]*\b[^>]*\brole\s*=\s*["']tabpanel["'])/i).slice(1);
  assert.ok(panels.length > 0, '#install has tab panels');
  panels.forEach((panel, index) => {
    const panelCopies = copyTexts(panel);
    assert.ok(panelCopies.length > 0, `tab panel ${index + 1} has a copy command`);
    const text = textOf(panel);
    for (const command of panelCopies) {
      assert.ok(text.includes(command), `tab panel ${index + 1} does not show its copy command: ${command}`);
    }
  });

  assert.match(textOf(html), /pgs acp answers quota\/status over stdio/);

  // Commands that do not exist in the CLI stay off the page.
  for (const name of ['index.html', 'js/app.mjs']) {
    const text = collapse(read(name));
    for (const phrase of ['pgs run', 'pgs acp serve', 'skill install']) {
      assert.ok(!text.includes(phrase), `${name} mentions "${phrase}"`);
    }
  }
});

test('the hero copy button targets #install-cmd, which holds the exact install command', () => {
  const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
  const hero = /<section\b[^>]*\bid\s*=\s*["']top["'][^>]*>([\s\S]*?)<\/section>/i.exec(html);
  assert.ok(hero, 'the hero section exists');

  const targets = [];
  for (const [, attrs] of hero[1].matchAll(/<button\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi)) {
    const target = attr(attrs, 'data-copy-target');
    if (target !== null) targets.push(target);
  }
  assert.equal(targets.length, 1, 'the hero has exactly one copy button with data-copy-target');
  // The target names the element id, with or without a leading "#".
  assert.equal(targets[0].replace(/^#/, ''), 'install-cmd', 'the hero copy button points to #install-cmd');

  const installCmd = /<code\b[^>]*\bid\s*=\s*["']install-cmd["'][^>]*>([\s\S]*?)<\/code>/i.exec(html);
  assert.ok(installCmd, '#install-cmd exists');
  assert.equal(textOf(installCmd[1]), INSTALL_COMMAND);
});

test('the command validator enforces task, skill and jsonrpc argument rules', () => {
  const ok = [
    INSTALL_COMMAND,
    'pgs plan "refactor the auth module" --complexity complex',
    "pgs exec 'fix the bug' --yes",
    'npx poolguyswag plan "refactor the auth module" --demo',
    'pgs skill --install claude',
    'pgs skill --install codex',
    'pgs skill --print',
    'pgs budget --demo --acp --jsonrpc',
    'npm install -g poolguyswag && pgs budget --demo',
  ];
  for (const command of ok) assert.deepEqual(commandProblems(command), [], command);

  const bad = [
    'pgs plan',
    'pgs plan --complexity complex',
    'pgs plan --complexity complex "refactor the auth module"',
    'pgs plan refactor the auth module',
    'pgs plan "  "',
    'pgs exec',
    'pgs exec --yes "fix the bug"',
    'pgs skill',
    'pgs skill --install',
    'pgs skill --install cursor',
    'pgs skill install claude',
    'pgs budget --jsonrpc',
    'pgs budget --demo && pgs budget --jsonrpc',
  ];
  for (const command of bad) assert.equal(commandProblems(command).length, 1, command);
});

test('no site file names a terminal app or a local home path', () => {
  const banned = ['ghostty', 'iterm', '/users/', '/home/'];
  const files = siteFiles();
  assert.ok(files.length >= 3, 'the scan sees the site files');
  const findings = [];
  for (const url of files) {
    // latin1 keeps binary assets searchable for these ASCII strings.
    const text = readFileSync(url, 'latin1').toLowerCase();
    for (const word of banned) if (text.includes(word)) findings.push(`${nameOf(url)}: ${word}`);
  }
  assert.deepEqual(findings, []);
});

test('the page loads nothing from other origins', () => {
  const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
  const problems = [];
  let seen = 0;
  for (const [, rawTag, attrs] of html.matchAll(/<([a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi)) {
    const tag = rawTag.toLowerCase();
    if (tag === 'meta') {
      const key = attr(attrs, 'property') ?? attr(attrs, 'name') ?? '';
      const content = attr(attrs, 'content') ?? '';
      if (/^(?:og|twitter):/i.test(key) && isExternal(content) && !content.startsWith(SELF)) {
        problems.push(`<meta ${key}> content="${content}"`);
      }
      continue;
    }
    for (const name of ['src', 'href', 'poster', 'data']) {
      const url = attr(attrs, name);
      if (url === null) continue;
      seen += 1;
      if (!isExternal(url)) continue;
      const canonical = tag === 'link' && /\bcanonical\b/i.test(attr(attrs, 'rel') ?? '');
      const allowed = tag === 'a' ? ANCHOR_OK.some((pattern) => pattern.test(url)) : canonical && url.startsWith(SELF);
      if (!allowed) problems.push(`<${tag}> ${name}="${url}"`);
    }
  }
  assert.ok(seen >= 3, 'the scan sees the page links');
  assert.deepEqual(problems, []);

  const css = read('styles.css');
  assert.ok(!/url\(\s*["']?\s*(?:https?:|\/\/)/i.test(css), 'styles.css has no external url()');
  assert.ok(!/@import/i.test(css), 'styles.css has no import rule');
});

test('browser JS uses no network, storage or dynamic-code APIs', () => {
  const banned = [
    'fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'EventSource', 'localStorage',
    'sessionStorage', 'document.cookie', 'innerHTML', 'eval(', 'new Function',
  ];
  const files = siteFiles().filter((url) => /^(?:js|shims)\/.*\.m?js$/.test(nameOf(url)));
  assert.ok(files.some((url) => nameOf(url).startsWith('js/')), 'site/js has modules');
  assert.ok(files.some((url) => nameOf(url).startsWith('shims/')), 'site/shims has modules');
  const findings = [];
  for (const url of files) {
    const text = readFileSync(url, 'utf8');
    for (const word of banned) if (text.includes(word)) findings.push(`${nameOf(url)}: ${word}`);
  }
  assert.deepEqual(findings, []);
});

test('site text is English only and free of money and tracking words', () => {
  const cjk = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
  const words = [
    'sponsor', 'donate', 'donation', 'pricing', 'checkout', 'crypto', 'bitcoin', 'web3', 'nft',
    'airdrop', 'analytics', 'gtag', 'google-analytics', 'plausible', 'umami', 'tracking',
  ];
  const banned = new RegExp(`\\b(?:${words.join('|')})\\b`, 'i');
  const files = siteFiles().filter((url) => /\.(?:html|css|mjs|js|json|svg|txt)$/.test(nameOf(url)));
  assert.ok(files.length >= 3, 'the scan sees the site files');
  const findings = [];
  for (const url of files) {
    readFileSync(url, 'utf8').split('\n').forEach((line, index) => {
      // The Node-only tools may import the hashing builtin; that specifier is not page copy.
      const text = line.replace(/node:crypto/g, '');
      if (cjk.test(text)) findings.push(`${nameOf(url)}:${index + 1}: CJK character`);
      const hit = banned.exec(text);
      if (hit) findings.push(`${nameOf(url)}:${index + 1}: ${hit[0].toLowerCase()}`);
    });
  }
  assert.deepEqual(findings, []);
});

test('the CSP is strict and carries the importmap hash', () => {
  const html = read('index.html');
  const meta = /<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy["'][^>]*>/i.exec(html);
  assert.ok(meta, 'a CSP meta tag exists');
  const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(meta[0]);
  assert.ok(content, 'the CSP meta has a content attribute');
  const directives = new Map(
    content[1].split(';').map((part) => part.trim().split(/\s+/)).filter((tokens) => tokens[0]).map(([name, ...values]) => [name.toLowerCase(), values]),
  );
  assert.deepEqual(directives.get('default-src'), ["'self'"]);
  assert.deepEqual(directives.get('connect-src'), ["'none'"]);
  const scriptSrc = directives.get('script-src') ?? [];
  assert.ok(scriptSrc.includes("'self'"), "script-src allows 'self'");
  assert.ok(
    scriptSrc.includes(`'sha256-${importmapHash(html)}'`),
    'script-src is missing the importmap hash. Run: node site/tools/csp-hash.mjs --write',
  );
  assert.ok(!scriptSrc.some((value) => /unsafe/i.test(value)), 'script-src has no unsafe-* source');
});
