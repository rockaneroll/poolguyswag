// The row of avatars in the README: who is in it, what the picture may hold,
// and that the site is published with it after every merge. Nothing here goes online.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { draw, findPeople, makeRow } from '../.github/scripts/contributors.mjs';
import { ROOT } from './helpers.mjs';

const REPO = 'Owner/pgs';
const LIMIT = { timeout: 10_000 };
const by = (login, id, type = 'User') => ({ author: { login, id, type } });
const picture = (type = 'image/png', body = 'picture') => new Response(body, { headers: { 'content-type': type } });

/** GitHub with these commits, newest first. `avatars` maps an id to a function that answers. */
function github(commits, avatars = {}) {
  const requests = [];
  const fetch = async (address, { headers = {} } = {}) => {
    const url = new URL(address);
    requests.push({ url, headers });
    if (url.host === 'avatars.githubusercontent.com') return (avatars[url.pathname.split('/').at(-1)] ?? picture)();
    assert.equal(`${url.host}${url.pathname}`, 'api.github.com/repos/Owner/pgs/commits');
    assert.equal(url.searchParams.get('sha'), 'main');
    const size = Number(url.searchParams.get('per_page'));
    const start = (Number(url.searchParams.get('page')) - 1) * size;
    return Response.json(commits.slice(start, start + size));
  };
  return { fetch, requests, wait: async () => {}, warn: () => {} };
}

test('the row has everyone with a commit on main once, in the order they joined, without the owner and bots', LIMIT, async () => {
  // The first to join also has the newest commit, so the order cannot come from the latest one.
  const commits = [by('first', 1), by('second', 2), by('owner', 9), by('helper[bot]', 8, 'Bot'), { author: null }, {}, by('second', 2), by('first', 1), by('Owner', 9)];
  assert.deepEqual(await findPeople(REPO, github(commits)), [{ id: 1, login: 'first' }, { id: 2, login: 'second' }]);
});

test('commits beyond the first page count too', LIMIT, async () => {
  for (const older of [99, 100, 199, 200]) {
    const site = github([...Array.from({ length: older }, () => by('new', 2)), by('early', 1)]);
    assert.deepEqual((await findPeople(REPO, site)).map(({ login }) => login), ['early', 'new'], `${older}`);
  }
});

test('the token goes to the GitHub API only', LIMIT, async () => {
  const site = github([by('first', 1)]);
  await makeRow(REPO, { ...site, token: 'abc' });
  assert.deepEqual(site.requests.map(({ url, headers }) => [url.host, headers.authorization]), [
    ['api.github.com', 'Bearer abc'],
    ['avatars.githubusercontent.com', undefined],
  ]);
});

test('the file holds every picture itself and loads nothing', LIMIT, async () => {
  const { svg } = await makeRow(REPO, github([by('second', 2), by('first', 1)], { 2: () => picture('image/jpeg', 'other') }));
  const data = (type, body) => `data:${type};base64,${Buffer.from(body).toString('base64')}`;
  assert.deepEqual([...svg.matchAll(/href="([^"]*)"/g)].map((match) => match[1]), [data('image/png', 'picture'), data('image/jpeg', 'other')]);
  assert.deepEqual([...svg.matchAll(/<title>([^<]*)/g)].map((match) => match[1]), ['first', 'second']);
  assert.doesNotMatch(svg.replace('http://www.w3.org/2000/svg', ''), /https?:|<script|<style|<foreignObject/i);
  assert.equal(svg.match(/<image [^>]*clip-path="url\(#round\)"/g).length, 2, 'every picture is round');
});

test('a login cannot add markup', () => {
  const svg = draw([{ login: `</title><script>"'&`, picture: 'data:image/png;base64,"/>' }]);
  assert.doesNotMatch(svg, /<script|"\/>"/);
  assert.ok(svg.includes('<title>&#60;/title&#62;&#60;script&#62;&#34;&#39;&#38;</title>'));
});

test('the picture is as large as its people: 12 in a row, then a new row', () => {
  const size = (count) => / width="(\d+)" height="(\d+)" viewBox="0 0 \1 \2"/.exec(draw(Array.from({ length: count }, (_, i) => ({ login: `p${i}` })))).slice(1).map(Number);
  assert.deepEqual(size(1), [40, 40]);
  assert.deepEqual(size(12), [568, 40]);
  assert.deepEqual(size(13), [568, 88]);
  const places = [...draw(Array.from({ length: 13 }, (_, i) => ({ login: `p${i}` }))).matchAll(/translate\((\d+) (\d+)\)/g)].map((match) => `${match[1]},${match[2]}`);
  assert.equal(new Set(places).size, 13);
  assert.deepEqual([places[0], places[11], places[12]], ['0,0', '528,0', '0,48']);
});

test('a request is tried three times', LIMIT, async () => {
  let calls = 0;
  const flaky = github([by('first', 1)], { 1: () => (++calls < 3 ? new Response('', { status: 502 }) : picture()) });
  assert.match((await makeRow(REPO, flaky)).svg, /<image /);
  assert.equal(calls, 3);
});

test('a picture that does not come, or is no picture, leaves a grey circle and a warning', LIMIT, async () => {
  const bad = { 1: () => new Response('', { status: 404 }), 2: () => picture('image/svg+xml', '<svg/>'), 3: () => picture('image/png', 'x'.repeat(200_001)) };
  const warnings = [];
  const site = github([by('fine', 4), by('large', 3), by('odd', 2), by('gone', 1)], bad);
  const { svg } = await makeRow(REPO, { ...site, warn: (text) => warnings.push(text) });
  assert.equal(svg.match(/<title>/g).length, 4);
  assert.equal(svg.match(/<image /g).length, 1);
  assert.deepEqual(warnings.map((text) => text.split(':')[0]), ['no picture for gone', 'no picture for odd', 'no picture for large']);
});

test('without the list of commits, or with nobody in it, there is no file', LIMIT, async () => {
  const down = { fetch: async () => new Response('', { status: 503 }), wait: async () => {} };
  await assert.rejects(makeRow(REPO, down), /api\.github\.com.*HTTP 503/);
  await assert.rejects(makeRow(REPO, github([by('owner', 9)])), /found nobody/);
});

test('the program writes the file with the token of the run, or fails without one', LIMIT, () => {
  const dir = mkdtempSync(join(tmpdir(), 'pgs-row-'));
  // Loaded before the script: its fetch answers from here, so nothing goes online.
  const stub = (status) => `data:text/javascript,${encodeURIComponent(`globalThis.fetch = async (url, { headers = {} } = {}) => url.includes('/commits?')
    ? Response.json([{ author: { login: headers.authorization === 'Bearer abc' ? 'first' : 'stranger', id: 1, type: 'User' } }], { status: ${status} })
    : new Response('picture', { headers: { 'content-type': 'image/png' } });
    globalThis.setTimeout = (done) => { queueMicrotask(done); };`)}`;
  const run = (status, file) => spawnSync(process.execPath, ['--import', stub(status), join(ROOT, '.github/scripts/contributors.mjs'), file], {
    encoding: 'utf8', timeout: 8_000, env: { PATH: process.env.PATH, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: 'abc' },
  });
  try {
    const good = run(200, join(dir, 'good.svg'));
    assert.equal(good.status, 0, good.stderr);
    assert.match(readFileSync(join(dir, 'good.svg'), 'utf8'), /<title>first<\/title>/);
    const bad = run(503, join(dir, 'bad.svg'));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^contributors: .*HTTP 503/);
    assert.equal(existsSync(join(dir, 'bad.svg')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every merge publishes the row at the address the README shows', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/pages.yml'), 'utf8').replace(/^\s*#.*$/gm, '');
  assert.match(workflow, /^on:\n  push:\n    branches: \[main\]\n  workflow_dispatch:$/m, 'no path filter: any merge can bring a new person');
  assert.match(workflow, /run: node \.github\/scripts\/contributors\.mjs _site\/contributors\.svg\n\s+env:\n\s+GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.equal(workflow.match(/github\.token/g).length, 1, 'only that step gets the token');
  assert.doesNotMatch(workflow, /continue-on-error/, 'without the row the site is not published');
  assert.ok(workflow.indexOf('mkdir _site') < workflow.indexOf('_site/contributors.svg'));
  assert.ok(workflow.indexOf('_site/contributors.svg') < workflow.indexOf('upload-pages-artifact'));
  assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes('src="https://rockaneroll.github.io/poolguyswag/contributors.svg"'));
});
