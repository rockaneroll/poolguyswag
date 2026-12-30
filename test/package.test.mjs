// Package metadata and docs: what the SPEC fixes, and README samples that match real output.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.mjs';
import { BUILTIN_POOL_IDS, PROVIDERS } from '../src/model.mjs';
import { COMMAND_HELP } from '../src/help.mjs';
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

test('package.json links to the site, the source and the issues, and tests run before a publish', () => {
  assert.equal(pkg.homepage, 'https://rockaneroll.github.io/poolguyswag/');
  assert.deepEqual(pkg.repository, { type: 'git', url: 'git+https://github.com/rockaneroll/poolguyswag.git' });
  assert.deepEqual(pkg.bugs, { url: 'https://github.com/rockaneroll/poolguyswag/issues' });
  assert.equal(pkg.author, 'rockaneroll (https://github.com/rockaneroll)');
  assert.equal(pkg.scripts.prepublishOnly, 'npm test');
  // Install hooks would run code on the user's machine.
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(hook in pkg.scripts, false, hook);
});

test('every README image has an absolute address, so it also shows outside the repository', () => {
  const images = [...read('README.md').matchAll(/\s(?:src|srcset)="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(images.length >= 3, 'the scan sees the logo and the demo');
  images.push(...[...read('README.md').matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((match) => match[1]).filter((url) => !/^https:\/\/(?:github\.com|img\.shields\.io)\//.test(url)));
  const base = 'https://raw.githubusercontent.com/rockaneroll/poolguyswag/main/';
  // Drawn when the site is published, so it is no file here; contributors.test.mjs checks that it is.
  const drawn = 'https://rockaneroll.github.io/poolguyswag/contributors.svg';
  for (const image of images.filter((url) => url !== drawn)) {
    assert.ok(image.startsWith(base), image);
    assert.ok(existsSync(join(ROOT, image.slice(base.length))), image);
  }
});

test('the README also reads well on npm, which shows the copy in the package', () => {
  const readme = read('README.md');
  assert.doesNotMatch(readme, /^\s*```mermaid/m, 'npm shows a Mermaid diagram as code');
  const install = /^## Install$([\s\S]*?)^## /m.exec(readme)[1];
  for (const command of ['npx poolguyswag@latest', 'npm install -g poolguyswag`', 'pgs --version', 'npm install -g poolguyswag@latest', 'npm uninstall -g poolguyswag']) {
    assert.ok(install.includes(command), command);
  }
  assert.ok(install.includes(`Node.js ${pkg.engines.node.slice(2)} or newer`));
  assert.ok(install.includes(`(https://www.npmjs.com/package/${pkg.name})`));
  assert.equal('dependencies' in pkg, false);
});

test('the docs and the roadmap know every provider and command that exists', () => {
  const config = read('docs/configuration.md');
  const example = JSON.parse(/<summary>Example <code>poolguyswag\.config\.json<\/code><\/summary>\s+```json\n([\s\S]*?)```/.exec(config)[1]);
  assert.deepEqual(Object.keys(example.probes).sort(), Object.keys(DEFAULT_CONFIG.probes).sort());
  for (const command of Object.keys(COMMAND_HELP)) assert.match(read('docs/commands.md'), new RegExp(`^## ${command}$`, 'm'));
  const reserved = /cannot reuse a built-in id\s+\(([^)]*)\)/.exec(config)[1].match(/[a-z-]+/g);
  assert.deepEqual(reserved, Object.values(BUILTIN_POOL_IDS));
  const providers = /`provider` \(([^)]*)\)/.exec(config)[1].match(/[a-z-]+/g);
  assert.deepEqual(providers, [...PROVIDERS]);
  for (const [type, route] of Object.entries(DEFAULT_CONFIG.routes)) {
    const row = read('docs/routing.md').split('\n').find((line) => line.startsWith('| ') && line.split('|')[1].includes(`\`${type}\``));
    assert.deepEqual(row.split('|')[2].match(/@?[a-z-]+/g).filter((word) => word !== 'only'), [...route], type);
  }
  const today = /^## Native live probes$\s+([\s\S]*?manual pool)/m.exec(read('ROADMAP.md'))[1];
  for (const name of Object.keys(DEFAULT_CONFIG.probes)) assert.match(today, new RegExp(name, 'i'));
  assert.match(today, /Gemini CLI and Cursor are detected, without their quota/);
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

test('README and docs samples are the real --demo output', async () => {
  // The whole output is one block on the page; only the clock time may differ.
  const plain = (text) => text.trimEnd().replace(/checked \d\d:\d\d/, 'checked HH:MM');
  const same = (page, text) => {
    const blocks = [...read(page).matchAll(/^```text\n([^]*?)^```$/gm)].map(([, block]) => plain(block));
    assert.ok(text.length > 0 && blocks.includes(plain(text)), `${page} is missing:\n${text}`);
  };
  same('README.md', (await runCli(['budget', '--demo', '--no-color'])).stdout);
  same('docs/commands.md', (await runCli(['plan', 'refactor the auth module and add tests', '--type', 'code', '--complexity', 'complex', '--demo', '--no-color'])).stdout);
  same('docs/commands.md', (await runCli(['exec', 'refactor the auth module and add tests', '--type', 'code', '--complexity', 'complex', '--demo', '--no-color'])).stdout);
});

test('every source and test file stays small', () => {
  for (const dir of ['src', 'src/probes', 'test', 'bin', '.github/scripts']) {
    for (const name of readdirSync(join(ROOT, dir)).filter((file) => file.endsWith('.mjs'))) {
      const lines = read(join(dir, name)).split('\n').length;
      assert.ok(lines <= 350, `${dir}/${name} has ${lines} lines`);
    }
  }
});
