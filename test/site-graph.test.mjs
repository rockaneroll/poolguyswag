
// Site wiring: every node: builtin the browser-loaded core reaches has a shim,
// the dev server routes safely, and the Pages workflow deploys without secrets.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { test } from 'node:test';
import { startServer } from '../site/tools/serve.mjs';

const SITE = new URL('../site/', import.meta.url);
const SRC = new URL('../src/', import.meta.url);
const read = (url) => readFileSync(url, 'utf8');

const ENTRY_MODULES = ['router.mjs', 'render.mjs', 'model.mjs', 'config.mjs', 'probes/claude.mjs', 'probes/codex.mjs', 'probes/deepseek.mjs', 'probes/manual.mjs'];
const FROM_RE = /^[ \t]*(?:import|export)\s+([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gm;
const SIDE_EFFECT_RE = /^[ \t]*import\s*['"]([^'"]+)['"]/gm;
const CORE_REF_RE = /['"]\.\.\/core\/([^'"]+)['"]/g;
const IMPORTMAP_RE = /<script\b[^>]*type="importmap"[^>]*>([\s\S]*?)<\/script>/;

/**
 * Names a module must export to satisfy an import clause such as "def, { a, b as c }".
 * @param {string} clause
 * @returns {string[]}
 */
function importedNames(clause) {
  const braces = /\{([^}]*)\}/.exec(clause);
  const named = braces ? braces[1].split(',').map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean) : [];
  return /^[A-Za-z_$]/.test(clause) ? ['default', ...named] : named;
}

/**
 * Follow relative static imports/exports from the given src/ modules.
 * @param {string[]} entries paths relative to src/
 * @returns {{ builtins: Map<string, Set<string>>, bare: string[] }}
 */
function walkCore(entries) {
  const builtins = new Map();
  const bare = [];
  const seen = new Set();
  const queue = entries.map((name) => new URL(name, SRC));
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file.href)) continue;
    seen.add(file.href);
    assert.ok(file.href.startsWith(SRC.href), `${file.pathname.split('/').pop()} is imported from outside src/`);
    const name = file.href.slice(SRC.href.length);
    const source = read(file);
    const imports = [...source.matchAll(FROM_RE)].map((match) => [match[2], importedNames(match[1])]);
    for (const match of source.matchAll(SIDE_EFFECT_RE)) imports.push([match[1], []]);
    for (const [specifier, names] of imports) {
      if (specifier.startsWith('.')) queue.push(new URL(specifier, file));
      else if (!specifier.startsWith('node:')) bare.push(`${name}: ${specifier}`);
      else {
        if (!builtins.has(specifier)) builtins.set(specifier, new Set());
        for (const binding of names) builtins.get(specifier).add(binding);
      }
    }
  }
  return { builtins, bare };
}

/**
 * Raw HTTP request: unlike fetch() it does not normalize ".." in the path.
 * @param {number} port
 * @param {string} path
 * @param {string} [method]
 * @returns {Promise<{ status: number, type: string }>}
 */
function send(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] ?? '' }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('every node: builtin the core reaches is mapped to a shim that exports the imported names', async () => {
  // Core modules the site's own scripts load, e.g. import('../core/router.mjs').
  const jsDir = new URL('js/', SITE);
  const siteCore = readdirSync(jsDir)
    .filter((name) => name.endsWith('.mjs'))
    .flatMap((name) => [...read(new URL(name, jsDir)).matchAll(CORE_REF_RE)].map((match) => match[1]));
  assert.ok(siteCore.length > 0, 'site/js imports the core through ../core/');
  for (const name of siteCore) assert.ok(existsSync(new URL(name, SRC)), `../core/${name} has no src/${name}`);

  const { builtins, bare } = walkCore([...new Set([...ENTRY_MODULES, ...siteCore])]);
  assert.ok(builtins.size > 0, 'the walk finds node: imports');
  assert.deepEqual(bare, [], 'bare specifiers cannot load in the browser');

  const importmap = IMPORTMAP_RE.exec(read(new URL('index.html', SITE)));
  assert.ok(importmap, 'index.html has an inline importmap');
  const imports = JSON.parse(importmap[1]).imports ?? {};
  for (const [specifier, names] of builtins) {
    const mapped = imports[specifier];
    assert.equal(typeof mapped, 'string', `${specifier} is missing from the importmap`);
    const shimUrl = new URL(mapped, SITE);
    assert.ok(shimUrl.href.startsWith(SITE.href), `${specifier} maps outside site/`);
    const shim = await import(shimUrl.href);
    for (const name of names) assert.ok(name in shim, `${mapped} does not export "${name}" (imported from ${specifier})`);
  }
});

test('the dev server maps /core and /assets, blocks traversal and rejects non-GET methods', async () => {
  const server = startServer({ port: 0, host: '127.0.0.1' });
  try {
    await once(server, 'listening');
    const { port } = server.address();

    const home = await send(port, '/');
    assert.equal(home.status, 200);
    assert.match(home.type, /^text\/html/);

    const core = await send(port, '/core/router.mjs');
    assert.equal(core.status, 200);
    assert.match(core.type, /javascript/);

    const logo = await send(port, '/assets/logo-mark-dark.svg');
    assert.equal(logo.status, 200);
    assert.match(logo.type, /^image\/svg\+xml/);

    for (const path of ['/core/../package.json', '/%2e%2e/package.json']) {
      const escaped = await send(port, path);
      assert.ok([403, 404].includes(escaped.status), `${path} -> ${escaped.status}`);
    }

    assert.equal((await send(port, '/', 'POST')).status, 405);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

test('the Pages workflow deploys with minimal permissions and no secrets', () => {
  const workflow = read(new URL('../.github/workflows/pages.yml', import.meta.url));
  assert.match(workflow, /actions\/deploy-pages/);
  assert.ok(!workflow.includes('secrets.'), 'the workflow references no secrets');

  // Indentation-aware scan: which permissions block each line belongs to.
  const topLevel = [];
  const owners = [];
  const grants = [];
  let section = '';
  let job = '';
  let permsIndent = -1;
  let permsOwner = '';
  for (const raw of workflow.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    const text = line.trim();
    if (text === '' || text.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      section = text;
      job = '';
    } else if (section === 'jobs:' && indent === 2 && /^[\w-]+:$/.test(text)) {
      job = text.slice(0, -1);
    }
    if (permsIndent >= 0 && indent <= permsIndent) permsIndent = -1;
    if (permsIndent >= 0 && permsOwner === 'top-level') topLevel.push(text);
    if (/^permissions:/.test(text)) {
      permsIndent = indent;
      permsOwner = indent === 0 ? 'top-level' : job || section;
      owners.push(permsOwner);
      // An inline value such as "permissions: write-all" counts as a top-level grant.
      if (indent === 0 && text !== 'permissions:') topLevel.push(text);
    }
    const grant = /^(pages|id-token):\s*write$/.exec(text);
    if (grant) grants.push(`${permsIndent >= 0 ? permsOwner : 'outside a permissions block'}: ${grant[1]}`);
  }
  assert.deepEqual(topLevel, ['contents: read'], 'top-level permissions grant contents: read only');
  assert.deepEqual(owners, ['top-level', 'deploy'], 'only the deploy job has its own permissions block');
  assert.deepEqual(
    grants.sort(),
    ['deploy: id-token', 'deploy: pages'],
    'pages: write and id-token: write appear only inside the deploy job',
  );
});
