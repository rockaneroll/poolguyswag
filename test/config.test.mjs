// Config: lookup order, deep merge over defaults, validation messages.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { test } from 'node:test';
import { ConfigError, DEFAULT_CONFIG, findConfigFile, loadConfig, mergeConfig, resolveConfig } from '../src/config.mjs';
import { BIN, fakeKey, tempDir } from './helpers.mjs';

function write(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}
const warm = (value) => ({ thresholds: { warm: value } });

/** "path: reason" for every problem resolveConfig() reports. */
function problemsOf(user) {
  try {
    resolveConfig(user, 'cfg');
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.problems.map(({ path, reason }) => `${path}: ${reason}`);
  }
}

test('lookup order: --config, then ./poolguyswag.config.json, then XDG, then ~/.config, then defaults', (t) => {
  const root = tempDir(t);
  const [cwd, home, xdg] = ['project', 'home', 'xdg'].map((name) => join(root, name));
  const env = { XDG_CONFIG_HOME: xdg };
  const load = (explicitPath) => loadConfig({ explicitPath, cwd, home, env });
  const seen = () => { const { config, origin } = load(); return [origin, config.thresholds.warm]; };

  assert.deepEqual(findConfigFile({ cwd, home, env }), { path: null, origin: 'defaults' });
  assert.deepEqual(seen(), ['defaults', 50]);

  const homeFile = write(join(home, '.config', 'poolguyswag', 'config.json'), warm(11));
  assert.deepEqual(seen(), ['user', 11]);
  assert.equal(load().path, homeFile);

  write(join(xdg, 'poolguyswag', 'config.json'), warm(22));
  assert.deepEqual(seen(), ['user', 22]);

  write(join(cwd, 'poolguyswag.config.json'), warm(33));
  assert.deepEqual(seen(), ['cwd', 33]);

  write(join(cwd, 'custom.json'), warm(44));
  const explicit = load('custom.json');
  assert.deepEqual([explicit.origin, explicit.config.thresholds.warm], ['flag', 44]);

  assert.throws(() => load('missing.json'), (error) => error instanceof ConfigError && /\(path not shown\): config file not found \(given with --config\)/.test(error.message));
});

test('the user config is deep-merged over the defaults', () => {
  const config = resolveConfig({ thresholds: { tight: 90 }, routes: { code: ['codex'] }, commands: { codex: 'codex exec --full-auto {task}' }, allowReserve: true });
  assert.deepEqual(config.thresholds, { ...DEFAULT_CONFIG.thresholds, tight: 90 });
  assert.deepEqual(config.routes.code, ['codex'], 'arrays replace the default wholesale');
  assert.deepEqual(config.routes.review, [...DEFAULT_CONFIG.routes.review]);
  assert.equal(config.commands.codex, 'codex exec --full-auto {task}');
  assert.equal(config.commands['claude-plan'], 'claude -p {task}');
  assert.equal(config.allowReserve, true);
});

test('built-in defaults match the documented ones and cannot be mutated', () => {
  assert.deepEqual(DEFAULT_CONFIG.thresholds, { warm: 50, tight: 85, shortWindowBlockHeavy: 70, expiringWithinDays: 14, minCreditBalance: 2 });
  assert.deepEqual(DEFAULT_CONFIG.probes, { claude: true, codex: true, deepseek: true, openrouter: true, copilot: true, gemini: true, cursor: true });
  assert.equal(DEFAULT_CONFIG.allowReserve, false);
  assert.deepEqual(DEFAULT_CONFIG.routes, {
    code: ['@expiring', 'claude-plan', 'codex', 'deepseek', 'cursor', 'copilot', 'gemini', 'openrouter'],
    review: ['@expiring', 'codex', 'claude-plan', 'deepseek', 'cursor', 'copilot', 'gemini', 'openrouter'],
    research: ['@expiring', 'claude-plan', 'codex', 'deepseek', 'cursor', 'copilot', 'gemini', 'openrouter'],
    bulk: ['deepseek', '@expiring', 'codex', 'claude-plan', 'openrouter', 'gemini', 'copilot', 'cursor'],
    image: ['codex'],
  });
  assert.ok(Object.isFrozen(DEFAULT_CONFIG.routes.code));
  const config = resolveConfig(undefined);
  config.routes.code.push('mine');
  assert.equal(DEFAULT_CONFIG.routes.code.includes('mine'), false, 'resolveConfig returns a private copy');
});

test('merge ignores prototype-polluting keys', () => {
  const merged = mergeConfig({ a: { b: 1 } }, JSON.parse('{"__proto__": {"polluted": true}, "a": {"c": 2}}'));
  assert.deepEqual(merged, { a: { b: 1, c: 2 } });
  assert.equal({}.polluted, undefined);
});

test('validation: every problem is reported as "<path>: <reason>"', () => {
  const cases = [
    [warm('fifty'), 'thresholds.warm: expected a number between 0 and 100, got a string'],
    [{ thresholds: { warm: 90, tight: 80 } }, 'thresholds.warm: must not be greater than thresholds.tight'],
    [{ treshholds: {} }, /^\(root\): unknown key \(not shown\) \(allowed: thresholds, pools, /],
    [{ allowReserve: 'yes' }, 'allowReserve: expected true or false, got a string'],
    [{ probes: { claude: 1 } }, 'probes.claude: expected true or false, got a number'],
    [{ probeTimeoutMs: 5 }, /^probeTimeoutMs: expected a number between 100 and 600000/],
    [{ routes: { poetry: [] } }, /^routes: unknown task type \(not shown\)/],
    [{ routes: { code: 'codex' } }, /^routes\.code: expected an array of pool ids/],
    [{ commands: { codex: 'codex exec "{task}"' } }, 'commands.codex: must contain {task} as its own word (the task is passed as one argument)'],
    [{ pools: {} }, 'pools: expected an array, got an object'],
    [{ pools: [{ label: 'x' }] }, 'pools[0].id: is required'],
    [{ pools: [{ id: 'codex' }] }, 'pools[0].id: this id is reserved by a built-in probe'],
    [{ pools: [{ id: 'a' }, { id: 'a' }] }, 'pools[1].id: duplicate pool id'],
    [{ pools: [{ id: 'a', kind: 'gift' }] }, /^pools\[0\]\.kind: expected one of subscription, credits, payg, reserve/],
    [{ pools: [{ id: 'a', balance: -1 }] }, /^pools\[0\]\.balance: expected a number >= 0/],
    [{ pools: [{ id: 'a', unit: 'Dollars' }] }, /^pools\[0\]\.unit: expected an ISO 4217 code/],
    [{ pools: [{ id: 'a', expiresAt: 'next week' }] }, /^pools\[0\]\.expiresAt: expected an ISO 8601 date/],
    [{ pools: [{ id: 'a', canRun: ['poetry'] }] }, /^pools\[0\]\.canRun\[0\]: expected one of code, review/],
    [{ pools: [{ id: 'a', command: 'run it' }] }, /^pools\[0\]\.command: must contain \{task\}/],
    [{ pools: [{ id: 'a', colour: 'blue' }] }, /^pools\[0\]: unknown key \(not shown\)/],
  ];
  for (const [user, expected] of cases) {
    const problems = problemsOf(user);
    const hit = problems.some((line) => (typeof expected === 'string' ? line === expected : expected.test(line)));
    assert.ok(hit, `expected ${expected}, got: ${problems.join(' | ') || 'no problems'}`);
  }
});

test('validation: all mistakes at once, valid configs pass, secrets are not echoed', () => {
  const several = problemsOf({ thresholds: { warm: 'x' }, allowReserve: 3, pools: [{ id: 'B A D' }] });
  assert.equal(several.length, 3);
  assert.throws(() => resolveConfig({ allowReserve: 3 }, 'my.json'), /^ConfigError: my\.json: invalid config\n {2}- allowReserve: expected true or false, got a number$/);
  assert.throws(() => resolveConfig([], 'my.json'), /my\.json: expected a JSON object, got an array/);

  const valid = { $schema: 'x', _comment: 'notes are fine', thresholds: { '//': 'here too' }, pools: [
    { id: 'claude-api', label: 'Claude API credits', provider: 'claude', kind: 'credits', balance: 80, granted: 100, unit: 'USD', expiresAt: '2027-01-31T00:00:00Z', canRun: ['code'], command: 'claude -p {task}', note: 'monthly', url: 'https://example.com/usage' },
  ] };
  assert.deepEqual(problemsOf(valid), []);

  const key = fakeKey();
  const [problem] = problemsOf({ allowReserve: key });
  assert.equal(problem, 'allowReserve: expected true or false, got a string');
});

test('unreadable or broken files are reported with a home-relative path', (t) => {
  const home = tempDir(t);
  write(join(home, '.config', 'poolguyswag', 'config.json'), '{ "thresholds": ');
  assert.throws(() => loadConfig({ cwd: join(home, 'none'), home, env: {} }), (error) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message.replaceAll(sep, '/'), /^~\/\.config\/poolguyswag\/config\.json: invalid JSON \(/);
    return true;
  });
  write(join(home, 'bad.json'), { thresholds: { tight: 'high' } });
  assert.throws(() => loadConfig({ explicitPath: 'bad.json', cwd: home, home, env: {} }), (error) => {
    assert.match(error.message.replaceAll(sep, '/'), /~\/bad\.json: invalid config\n {2}- thresholds\.tight: expected a number between 0 and 100, got a string/);
    return true;
  });
});

test('a named pipe config fails promptly in budget and plan, including local lookup', { skip: process.platform === 'win32' && 'needs mkfifo' }, (t) => {
  const dir = tempDir(t);
  const name = 'private-config-marker.json';
  const local = 'poolguyswag.config.json';
  execFileSync('mkfifo', [join(dir, name), join(dir, local)]);
  const commands = [
    [BIN, 'budget', '--demo', '--config', name],
    [BIN, 'plan', 'synthetic task', '--demo', '--config', name],
    // Exercise implicit local lookup without starting a live provider probe.
    ['--input-type=module', '-e', `import { loadConfig } from ${JSON.stringify(new URL('../src/config.mjs', import.meta.url).href)};
      try { loadConfig({ cwd: ${JSON.stringify(dir)}, home: ${JSON.stringify(dir)}, env: {} }); }
      catch (error) { console.error(error.message); process.exitCode = 1; }`],
  ];
  for (const args of commands) {
    const child = spawnSync(process.execPath, args, {
      encoding: 'utf8', cwd: dir, env: { HOME: dir, PATH: '' }, timeout: 5_000, killSignal: 'SIGKILL',
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.match(child.stderr, /not a regular file/);
    assert.doesNotMatch(child.stderr, /private-config-marker/);
  }
});

test('a directory is not a regular config file', (t) => {
  const dir = tempDir(t);
  assert.throws(() => loadConfig({ explicitPath: dir, cwd: dir, home: dir, env: {} }),
    (error) => error instanceof ConfigError && /not a regular file/.test(error.message));
});

test('a symbolic link to a regular config still works', { skip: process.platform === 'win32' && 'creating symlinks can require elevated privileges on Windows' }, (t) => {
  const dir = tempDir(t);
  const target = write(join(dir, 'target.json'), warm(44));
  const link = join(dir, 'link.json');
  symlinkSync(target, link);
  const { origin, config, path } = loadConfig({ explicitPath: link, cwd: dir, home: dir, env: {} });
  assert.deepEqual([origin, config.thresholds.warm, path], ['flag', 44, link]);
});
