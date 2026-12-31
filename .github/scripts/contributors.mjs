#!/usr/bin/env node
// Draws the row of avatars in the README: one round picture for every person
// with a commit on main, except the owner and bots, in the order they joined.
// .github/workflows/pages.yml runs it on every merge and publishes the file
// with the site, so the README keeps one address and nothing is committed.
//
// The people come from the list of commits: GitHub's own list of contributors
// can be hours old, and would miss the person who was merged a minute ago.
//
// Usage: GITHUB_REPOSITORY=<owner>/<name> node .github/scripts/contributors.mjs <file.svg>
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SIZE = 40;
const GAP = 8;
const PER_ROW = 12;
const PAGE = 100;
const TRIES = 3;
const MAX_BYTES = 200_000;
const IMAGE = /^image\/(?:png|jpeg|gif|webp)$/;

const escape = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.codePointAt(0)};`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** What `read` makes of the answer; three tries, because one failed request must not cost a picture. */
async function get(url, read, { fetch, wait, headers }) {
  for (let left = TRIES - 1; ; left -= 1) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await read(response);
    } catch (error) {
      if (left === 0) throw new Error(`${url}: ${error.message}`);
      await wait(2_000);
    }
  }
}

/** Everyone with a commit on main, first commit first. A commit without a GitHub account has no author here. */
export async function findPeople(repository, { fetch, wait = pause, token }) {
  const headers = { accept: 'application/vnd.github+json', ...(token && { authorization: `Bearer ${token}` }) };
  const owner = repository.split('/')[0].toLowerCase();
  const people = new Map();
  for (let page = 1; ; page += 1) {
    const url = `https://api.github.com/repos/${repository}/commits?sha=main&per_page=${PAGE}&page=${page}`;
    const commits = await get(url, (response) => response.json(), { fetch, wait, headers });
    for (const { author } of commits) {
      if (author?.type !== 'User' || author.login.toLowerCase() === owner) continue;
      people.delete(author.id); // the list starts with the newest commit
      people.set(author.id, { id: author.id, login: author.login });
    }
    if (commits.length < PAGE) return [...people.values()].reverse();
  }
}

/** The picture as a data: address, because a README shows no image that loads another one. */
async function avatar({ id }, { fetch, wait = pause }) {
  const url = `https://avatars.githubusercontent.com/u/${Number(id)}?s=${SIZE * 2}&v=4`;
  return get(url, async (response) => {
    const type = response.headers.get('content-type')?.split(';')[0];
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!IMAGE.test(type) || bytes.length > MAX_BYTES) throw new Error(`unexpected ${type}, ${bytes.length} bytes`);
    return `data:${type};base64,${bytes.toString('base64')}`;
  }, { fetch, wait });
}

/** @param {{ login: string, picture?: string }[]} people without a picture, the circle stays grey */
export function draw(people) {
  const step = SIZE + GAP;
  const width = Math.min(people.length, PER_ROW) * step - GAP;
  const height = Math.ceil(people.length / PER_ROW) * step - GAP;
  const r = SIZE / 2;
  const cells = people.map(({ login, picture }, index) => {
    const place = `translate(${(index % PER_ROW) * step} ${Math.floor(index / PER_ROW) * step})`;
    const image = picture ? `<image width="${SIZE}" height="${SIZE}" href="${escape(picture)}" clip-path="url(#round)"/>` : '';
    return `<g transform="${place}"><title>${escape(login)}</title><circle cx="${r}" cy="${r}" r="${r}" fill="#808080" fill-opacity=".25"/>${image}</g>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<clipPath id="round"><circle cx="${r}" cy="${r}" r="${r}"/></clipPath>`,
    ...cells,
    '</svg>',
    '',
  ].join('\n');
}

/**
 * An error stops the build, and the site that is online stays as it is: better
 * a row that is a day old than an empty one. Only a single picture may be missing.
 */
export async function makeRow(repository, options) {
  const people = await findPeople(repository, options);
  if (people.length === 0) throw new Error('found nobody, although people have contributed');
  const warn = options.warn ?? console.warn;
  const pictures = await Promise.all(people.map((person) => avatar(person, options).catch((error) => {
    warn(`no picture for ${person.login}: ${error.message}`);
    return undefined;
  })));
  return { people, svg: draw(people.map((person, index) => ({ ...person, picture: pictures[index] }))) };
}

async function main() {
  const file = process.argv[2];
  const repository = process.env.GITHUB_REPOSITORY;
  if (!file || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('usage: GITHUB_REPOSITORY=<owner>/<name> contributors.mjs <file.svg>');
  const { people, svg } = await makeRow(repository, { fetch: globalThis.fetch, token: process.env.GITHUB_TOKEN });
  writeFileSync(file, svg);
  console.log(`${people.length} people: ${people.map(({ login }) => login).join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`contributors: ${error.message}`);
    process.exitCode = 1;
  });
}
