// Privacy: the repo holds no secrets or personal data, and output never leaks a key.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { redact, sanitizeError, secretsFromEnv } from '../src/redact.mjs';
import { ROOT, fakeFetch, fakeKey, fixture, runCli, spawnPrinting } from './helpers.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git']);

/** What must never be committed. The patterns are written so they do not match themselves. */
const RULES = [
  ['key-like token', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['bearer token', /\bBearer\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{12,}/],
  ['email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/],
  ['absolute home or workspace path', /(?:\/(?:home|workspace|Users)\/|[A-Za-z]:\\Users\\)[A-Za-z0-9._-]/],
];

function repoFiles(dir = ROOT) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) return [];
    if (entry.isDirectory()) return repoFiles(join(dir, entry.name));
    return entry.isFile() ? [join(dir, entry.name)] : [];
  });
}

test('no repo file contains keys, bearer tokens, emails or machine-specific paths', () => {
  const files = repoFiles();
  assert.ok(files.length > 30, 'the scan sees the whole repo');
  const home = homedir();
  const deepHome = home.split(sep).filter(Boolean).length >= 2 ? home : null;
  const findings = [];
  for (const file of files) {
    const name = relative(ROOT, file);
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      for (const [what, pattern] of RULES) if (pattern.test(line)) findings.push(`${name}:${index + 1}: ${what}`);
      if (deepHome && line.includes(deepHome)) findings.push(`${name}:${index + 1}: home directory`);
    });
  }
  assert.deepEqual(findings, []);
});

test('the scan rules catch what they are meant to catch', () => {
  const samples = [fakeKey(), `Authorization: Bearer ${'a1b2'.repeat(6)}`, ['someone', 'example.com'].join('@'), ['', 'home', 'someone', 'notes.txt'].join('/'), ['', 'workspace', 'project'].join('/')];
  for (const sample of samples) assert.ok(RULES.some(([, pattern]) => pattern.test(sample)), sample.slice(0, 12));
});

test('redaction masks keys, credentials, emails and the home directory', () => {
  const key = fakeKey();
  const mail = ['someone', 'example.com'].join('@');
  const text = `failed for ${mail}: Bearer ${key} / api_key=${'z9'.repeat(8)} in /opt/me/project`;
  const out = redact(text, { home: '/opt/me' });
  assert.equal(out, 'failed for <redacted-email>: Bearer <redacted> / api_key=<redacted> in ~/project');
  assert.equal(redact('token 12345678-abcdef here', { secrets: ['12345678-abcdef'] }), 'token <redacted> here');
  assert.deepEqual(secretsFromEnv({ DEEPSEEK_API_KEY: key, PATH: '/usr/bin', MY_TOKEN: 'abcdef123', SHORT_KEY: 'abc' }), [key, 'abcdef123']);
  assert.equal(sanitizeError(new Error(`\u001b[31mboom\u001b[0m\n  ${key}`)), 'boom <redacted>');
  assert.equal(sanitizeError(undefined), 'unknown error');
  assert.ok(sanitizeError('x'.repeat(500)).length <= 160);
});

test('budget output never contains DEEPSEEK_API_KEY, whatever the API does', async () => {
  const key = fakeKey('deepseek');
  const env = { DEEPSEEK_API_KEY: key };
  const balance = fixture('deepseek-balance').available;
  const leaky = new Error(`connect failed (Authorization: Bearer ${key}; key=${key})`);
  const behaviors = [fakeFetch(balance), fakeFetch({ error: key }, { status: 401 }), fakeFetch(null, { reject: leaky })];

  for (const fetch of behaviors) {
    for (const format of [[], ['--json'], ['--acp'], ['--acp', '--jsonrpc']]) {
      fetch.calls.length = 0;
      const { code, stdout, stderr } = await runCli(['budget', ...format], { env, deps: { fetch, env } });
      assert.equal(code, 0);
      assert.equal(fetch.calls.length, 1, 'exactly one request');
      assert.equal(fetch.calls[0].init.headers.Authorization, `Bearer ${key}`, 'the key goes to the API…');
      assert.equal((stdout + stderr).includes(key), false, '…and nowhere else');
      assert.match(stdout, /DeepSeek|deepseek/);
    }
  }
  const ok = await runCli(['budget'], { env, deps: { fetch: behaviors[0], env } });
  assert.match(ok.stdout, /DeepSeek\s+balance\s+—\s+CN¥150\.00\s+—\s+CALM/);
  const failed = await runCli(['budget'], { env, deps: { fetch: behaviors[2], env } });
  assert.match(failed.stdout, /! DeepSeek: probe failed — connect failed \(Authorization: Bearer <redacted>/);
});

test('plan and exec never print environment values either', async () => {
  const key = fakeKey('anthropic');
  const env = { ANTHROPIC_API_KEY: key };
  const usage = JSON.stringify(fixture('claude-usage').typical.stdout);
  const probeSpawn = spawnPrinting({ stdout: usage });
  const execSpawn = spawnPrinting({ code: 0 });
  const deps = { which: (name) => (name === 'claude' ? '/opt/fake/bin/claude' : null), spawn: probeSpawn, env };

  const { code, stdout, stderr } = await runCli(['exec', 'tidy the changelog', '--yes'], { env, deps, spawn: execSpawn });
  assert.equal(code, 0);
  assert.match(stdout, /Use {3}Claude plan \(claude-plan\) · CALM/);
  assert.match(stdout, /note: ANTHROPIC_API_KEY is removed from the child environment/);
  assert.equal((stdout + stderr).includes(key), false);
  assert.equal('ANTHROPIC_API_KEY' in probeSpawn.calls[0].options.env, false, 'the /usage probe reads the subscription');
  assert.equal('ANTHROPIC_API_KEY' in execSpawn.calls[0].options.env, false, 'the run bills the subscription');
  assert.deepEqual(execSpawn.calls[0].args, ['-p', 'tidy the changelog']);

  const bad = await runCli(['plan', 'x', '--pool', key], { env, deps });
  assert.equal(bad.code, 2);
  assert.equal((bad.stdout + bad.stderr).includes(key), false, 'even a key pasted as an argument is masked in the error');
});
