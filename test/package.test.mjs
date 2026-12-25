// Package metadata and docs: what the SPEC fixes, and README samples that match real output.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT, runCli } from './helpers.mjs';

const read = (name) => readFileSync(join(ROOT, name), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json: bins, ESM, Node >= 22, Apache-2.0, zero dependencies, no funding', () => {
  assert.deepEqual(pkg.bin, { poolguyswag: 'bin/poolguyswag.mjs', pgs: 'bin/poolguyswag.mjs' });
  assert.deepEqual([pkg.name, pkg.type, pkg.license, pkg.engines.node], ['poolguyswag', 'module', 'Apache-2.0', '>=22']);
  assert.deepEqual(pkg.files, ['bin', 'src', 'skills', 'README.md', 'LICENSE', 'ROADMAP.md']);
  assert.match(pkg.scripts.test, /^node --test/);
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'funding']) assert.equal(key in pkg, false, key);
  assert.match(read('bin/poolguyswag.mjs'), /^#!\/usr\/bin\/env node\n/);
});

test('every exact version in the workflows is the Node version in .nvmrc', () => {
  const pinned = read('.nvmrc').trim();
  assert.match(pinned, /^\d+\.\d+\.\d+$/);
  for (const file of readdirSync(join(ROOT, '.github/workflows'))) {
    const code = read(`.github/workflows/${file}`).replace(/(^|\s)#.*/g, '');
    for (const [version] of code.matchAll(/(?<![\w.@])v?\d+\.\d+\.\d+(?![\w.])/g)) assert.equal(version, pinned, file);
  }
});

test('LICENSE is the full Apache-2.0 text with the project copyright line', () => {
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(license, /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/);
  assert.match(license, /END OF TERMS AND CONDITIONS/);
  assert.match(license, /^\s*Copyright 2026 The poolguyswag Authors$/m);
});

test('docs: honest about the ACP Draft, with a disclaimer and no funding links', () => {
  const readme = read('README.md');
  const flowed = readme.replace(/\n> /g, ' ').replace(/`/g, '').replace(/\s+/g, ' '); // the tagline is a wrapped blockquote
  assert.ok(flowed.includes(pkg.description), 'the tagline');
  assert.match(readme, /npx poolguyswag budget --demo/);
  assert.match(readme, /Draft and unstable/);
  assert.match(readme, /not an ACP agent/);
  assert.match(readme, /https:\/\/agentclientprotocol\.com\/rfds\/quotas-and-limits/);
  assert.match(readme, /not affiliated with, endorsed by or supported by\s+Anthropic,\s+OpenAI,\s+DeepSeek,\s+xAI,\s+Google,\s+Meta\s+or\s+Zed/);
  assert.match(readme, /no warranty/);
  for (const doc of [readme, read('ROADMAP.md')]) assert.doesNotMatch(doc, /sponsor|donat|funding|patreon|ko-fi|buy me a coffee|opencollective/i);
  assert.match(read('ROADMAP.md'), /receipts/);
});

test('repository links and install commands all name the current owner', () => {
  for (const name of ['README.md', 'site/index.html', '.github/ISSUE_TEMPLATE/config.yml']) {
    const owners = [...read(name).matchAll(/(?:github\.com\/|github:|\/\/)([\w-]+)(?:\.github\.io)?\/poolguyswag\b/g)].map((match) => match[1]);
    assert.ok(owners.length > 0, `${name} links to the repository`);
    assert.deepEqual([...new Set(owners)], ['rockaneroll'], name);
  }
});

test('README samples are the real --demo output', async () => {
  const readme = read('README.md');
  const sameAsReadme = (text) => {
    for (const line of text.trimEnd().split('\n').slice(1)) assert.ok(readme.includes(line), `README is missing: ${line}`);
  };
  sameAsReadme((await runCli(['budget', '--demo', '--no-color'])).stdout);
  sameAsReadme((await runCli(['plan', 'refactor the auth module and add tests', '--type', 'code', '--complexity', 'complex', '--demo', '--no-color'])).stdout);
  sameAsReadme((await runCli(['exec', 'refactor the auth module and add tests', '--type', 'code', '--complexity', 'complex', '--demo', '--no-color'])).stdout);
});

test('every source and test file stays small', () => {
  for (const dir of ['src', 'src/probes', 'test', 'bin']) {
    for (const name of readdirSync(join(ROOT, dir)).filter((file) => file.endsWith('.mjs'))) {
      const lines = read(join(dir, name)).split('\n').length;
      assert.ok(lines <= 350, `${dir}/${name} has ${lines} lines`);
    }
  }
});
