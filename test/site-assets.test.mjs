// Files the landing page and the README point to: every one exists, and the
// local server sends it with the type a browser needs.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { startServer } from '../site/tools/serve.mjs';

const ROOT = new URL('../', import.meta.url);
const SITE = new URL('site/', ROOT);
const PAGE = 'https://rockaneroll.github.io/poolguyswag/';
const LIMIT = { timeout: 10_000 };

/** @param {URL} url @returns {string} */
const read = (url) => readFileSync(url, 'utf8');

/** Where a deployed path comes from: docs/assets is served as assets/, src as core/. */
function sourceOf(path) {
  if (path.startsWith('assets/')) return new URL(`docs/${path}`, ROOT);
  if (path.startsWith('core/')) return new URL(`src/${path.slice(5)}`, ROOT);
  return new URL(path, SITE);
}

/** @returns {string[]} deployed paths of every local file the page, its styles and its scripts name */
function pageFiles() {
  const html = read(new URL('index.html', SITE)).replace(/<!--[\s\S]*?-->/g, '');
  const found = [...html.matchAll(/\s(?:src|href)="\.\/([^"#?]+)"/g)].map((match) => match[1]);
  found.push(...[...html.matchAll(/content="([^"]+\.(?:png|svg))"/g)].map((match) => match[1].replace(PAGE, '')));
  for (const name of readdirSync(SITE).filter((file) => file.endsWith('.css'))) {
    found.push(...[...read(new URL(name, SITE)).matchAll(/url\(["']?\.\/([^"')]+)/g)].map((match) => match[1]));
  }
  const scripts = new URL('js/', SITE);
  for (const name of readdirSync(scripts)) {
    const text = read(new URL(name, scripts));
    found.push(...[...text.matchAll(/'\.\/((?:art|assets|fonts)\/[^']+)'/g)].map((match) => match[1]));
    found.push(...[...text.matchAll(/(?:from|import)\s*\(?'\.\/([^']+)'/g)].map((match) => `js/${match[1]}`));
  }
  return [...new Set(found)];
}

function typeOf(port, path) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: `/${path}`, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(`${res.statusCode} ${res.headers['content-type'] ?? ''}`));
    });
    req.on('error', reject);
    req.end();
  });
}

test('every local file the page names exists', LIMIT, () => {
  const files = pageFiles();
  for (const kind of [/^art\/.*\.svg$/, /^fonts\/.*\.woff2$/, /^js\/.*\.mjs$/, /^assets\/logo-icon\.svg$/, /^assets\/social-preview\.png$/]) {
    assert.ok(files.some((path) => kind.test(path)), `the scan sees ${kind}`);
  }
  assert.deepEqual(files.filter((path) => !existsSync(sourceOf(path))), []);
});

test('every image the README shows exists', LIMIT, () => {
  const images = [...read(new URL('README.md', ROOT)).matchAll(/(?:src|srcset)="(docs\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(images.length >= 3, 'the scan sees the logo and the demo');
  assert.deepEqual(images.filter((path) => !existsSync(new URL(path, ROOT))), []);
});

test('no art or font lies around unused, and the open font carries its license', LIMIT, () => {
  const used = new Set(pageFiles());
  const unused = ['art', 'fonts'].flatMap((dir) => readdirSync(new URL(`${dir}/`, SITE)).map((name) => `${dir}/${name}`))
    .filter((path) => !used.has(path));
  assert.deepEqual(unused, ['fonts/OFL.txt']);
  const license = read(new URL('fonts/OFL.txt', SITE));
  assert.match(license, /Copyright 2020 The JetBrains Mono/);
  assert.match(license, /SIL OPEN FONT LICENSE\s+Version 1\.1/);
});

test('the dev server sends fonts, images and scripts with their own type', LIMIT, async () => {
  const server = startServer({ port: 0, host: '127.0.0.1' });
  try {
    await once(server, 'listening');
    const { port } = server.address();
    const want = { woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', css: 'text/css', mjs: 'text/javascript' };
    for (const path of pageFiles()) {
      const kind = path.split('.').pop();
      assert.ok(want[kind], `${path} has a known type`);
      assert.ok((await typeOf(port, path)).startsWith(`200 ${want[kind]}`), path);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

test('page scripts stay small', LIMIT, () => {
  // app.mjs predates the limit and holds the wiring of all page forms.
  const scripts = new URL('js/', SITE);
  const long = readdirSync(scripts).filter((name) => name !== 'app.mjs' && read(new URL(name, scripts)).split('\n').length > 350);
  assert.deepEqual(long, []);
});
