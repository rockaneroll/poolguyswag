// What the docs say about the network, checked against what the probes really do.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectPools } from '../src/probes/index.mjs';
import { ROOT, sealedDeps } from './helpers.mjs';

const read = (name) => readFileSync(join(ROOT, name), 'utf8');
const SOURCES = ['bin', 'src'].flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true }).filter((file) => file.endsWith('.mjs')).map((file) => `${dir}/${file.replaceAll('\\', '/')}`)).sort();

/** Every key or token variable the code mentions, so a new provider is seen without editing this test. */
const KEY_NAMES = [...new Set(SOURCES.flatMap((file) => read(file).match(/\b[A-Z][A-Z0-9_]*_(?:KEY|TOKEN)\b/g) ?? []))];

/** The part of each page that says what leaves the machine. */
const CLAIMS = {
  'README.md': /^## Privacy & Security$[\s\S]*?(?=^## )/m,
  'docs/privacy.md': /^# Privacy and security$[\s\S]*/m,
  'SECURITY.md': /^## Design summary$[\s\S]*?(?=^## )/m,
  'site/index.html': /<section id="trust"[\s\S]*?<\/dl>/,
  'site/llms.txt': /^### How it differs[\s\S]*?(?=^### How it picks)/m,
};

/** Run every probe with every CLI "installed" and record what it reaches for. */
async function observe(env) {
  const requests = [];
  const commands = new Set();
  await collectPools({
    deps: sealedDeps({
      env,
      which: (name) => `/bin/${name}`,
      spawn: (command) => {
        commands.add(command);
        throw new Error('not started in tests');
      },
      fetch: async (url, init) => {
        requests.push({ url: new URL(url), init });
        return { ok: true, status: 200, json: async () => ({}) };
      },
    }),
  });
  return { requests, commands: [...commands] };
}

/** The requests each key switches on, one key at a time. */
async function requestsByKey() {
  const found = [];
  for (const name of KEY_NAMES) {
    const key = `test-${name}`;
    for (const request of (await observe({ [name]: key })).requests) found.push({ name, key, ...request });
  }
  return found;
}

test('docs name every host pgs contacts, the key that enables it, and every CLI it starts', async () => {
  const requests = await requestsByKey();
  const { commands } = await observe({});
  assert.ok(requests.length > 0 && commands.length > 0, 'the probes ran');
  for (const [page, section] of Object.entries(CLAIMS)) {
    const text = read(page).match(section)?.[0];
    assert.ok(text, `${page} has the section`);
    for (const { name, url } of requests) for (const word of [url.host, name]) assert.ok(text.includes(word), `${page} names ${word}`);
    for (const cli of commands) assert.match(text, new RegExp(`(?:\`|<code>)${cli}(?:\`|</code>)`), `${page} names ${cli}`);
    assert.doesNotMatch(text, /only network (?:request|call)\b/i, page);
  }
});

test('a request is made only with its key, over HTTPS, with the key only in Authorization and no redirects', async () => {
  assert.deepEqual((await observe({})).requests, [], 'no key, no request');
  for (const { name, key, url, init } of await requestsByKey()) {
    const { method, redirect, headers, body } = init;
    assert.deepEqual([url.protocol, method, redirect, body], ['https:', 'GET', 'error', undefined], name);
    assert.ok(!url.href.includes(key), `${name} is not in the URL`);
    const carriers = Object.entries(headers).filter(([, value]) => value.includes(key));
    assert.deepEqual(carriers, [['Authorization', `Bearer ${key}`]], name);
  }
});

test('the only direct use of a network API is the default fetch handed to the probes', () => {
  const direct = /globalThis\.fetch|(?<![.\w])fetch\(|WebSocket|['"](?:node:)?(?:https?|http2|net|tls|dgram|dns)(?:\/promises)?['"]/g;
  const found = SOURCES.flatMap((file) => (read(file).match(direct) ?? []).map((use) => `${file}: ${use}`));
  assert.deepEqual(found, ['src/probes/index.mjs: globalThis.fetch', 'src/probes/openrouter.mjs: globalThis.fetch']);
});
