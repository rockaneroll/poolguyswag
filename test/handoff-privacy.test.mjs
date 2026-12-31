// Handoff: what must never show up in the summary, and what masking must not break.
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isPrivateFile, readWork, renderHandoff } from '../src/handoff.mjs';
import { env, git, handoff, repo, write } from './handoff-repo.mjs';
import { fakeKey, spawnPrinting } from './helpers.mjs';

test('contents of files that usually hold secrets stay out, also after a rename', async (t) => {
  const secret = 'plain-words-nobody-masks';
  const names = ['.env', 'app/.env.local', 'deploy.pem', 'config/credentials.json', '.npmrc', 'id_rsa', '.dev.vars', 'kubeconfig', 'auth.json'];
  const cwd = repo(t, { ...Object.fromEntries(names.map((name) => [name, 'old\n'.repeat(9)])), 'moved.env': `${secret}\n`.repeat(9), 'a.txt': 'one\n' });
  for (const name of names) write(cwd, name, `${'old\n'.repeat(9)}${secret}\n`);
  renameSync(join(cwd, 'moved.env'), join(cwd, 'harmless.txt'));
  git(cwd, 'add', '-A');
  write(cwd, 'a.txt', 'two\n');
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /\+two/, 'other files are still there');
  assert.doesNotMatch(stdout, new RegExp(secret));
  for (const name of names) assert.ok(stdout.includes(`M  ${name}  [may hold secrets, contents not shown]\n`), name);
});

test('a private file shows nothing under a new name, whatever the git settings', async (t) => {
  const secret = 'plain-words-nobody-masks';
  for (const setting of [null, ['status.renames', 'false'], ['diff.renames', 'false']]) {
    const cwd = repo(t, { '.env': `${secret}\n`.repeat(9), 'a.txt': 'one\n' });
    if (setting) git(cwd, 'config', ...setting);
    git(cwd, 'mv', '.env', 'harmless.txt');
    write(cwd, 'copy.txt', `${secret}\n`.repeat(9));
    write(cwd, 'a.txt', 'two\n');
    git(cwd, 'add', '-A');
    const { stdout } = await handoff(cwd);
    assert.match(stdout, /\+two/);
    assert.doesNotMatch(stdout, new RegExp(secret), String(setting));
  }
});

test('private file names', () => {
  for (const name of ['.env', '.ENV.production', 'a/b/.envrc', 'prod.env', 'x.PEM', 'keys/server.key', 'secrets/db.yml', 'aws_credentials', 'terraform.tfstate', 'secrets/', 'terraform.tfstate.backup', 'x.auto.tfvars.json', 'prod.env.local', 'server.key.bak', 'passwords.txt', 'private_key.txt', 'api-key.txt', 'token.txt', 'auth_tokens.json', '.htpasswd', '.dockercfg', 'AuthKey.p8', 'a.ppk', '.aws/config', 'key.pem~', 'prod.env-old', 'accessToken.txt', 'my_id_rsa', 'deploy_key', 'ssh_key.txt', '.vault_pass', 'creds.json', '.creds', 'aws_creds', 'db-creds.yml', 'prodCreds.json', 'auth_token.txt.old', 'tokens.txt.bak', 'tokens.csv', 'client_key.json', 'api key.txt']) assert.ok(isPrivateFile(name), name);
  for (const name of ['src/env.mjs', 'environment.md', 'keyboard.js', 'monkey.txt', 'README.md', 'tokenizer.js', 'src/tokens.mjs', 'src/tokens/list.mjs', 'docs/compass.md', 'sacred.txt', 'credstash.md']) assert.equal(isPrivateFile(name), false, name);
});

test('private file names of cloud tools, servers and app projects', () => {
  for (const name of ['.dev.vars', 'worker/.dev.vars.staging', '.netrc', '_netrc', '.pgpass', '.pypirc', '.s3cfg', '.boto', '.my.cnf', '.mylogin.cnf', '.databrickscfg', '.terraformrc', 'terraform.rc', 'kubeconfig', 'infra/kubeconfig.yaml', 'prod.kubeconfig', 'kubeconfig-prod', 'my_kubeconfig.yml.bak', '.codex/auth.json', 'auth.json.old', 'api/local.settings.json', 'ssh_host_rsa_key', 'etc/ssh_host_ed25519_key.pub', 'android/key.properties', 'keystore.properties', 'signing.properties', 'service-account.json', 'gcp/serviceAccount.prod.json', 'my-service_account.json~', 'service account.json', 'wp-config.php']) assert.ok(isPrivateFile(name), name);
  for (const name of ['src/kubeconfig.go', 'pkg/kubeconfig/load.go', 'kubeconfig_test.go', 'kubeconfig-loader.ts', 'src/auth.mjs', 'auth.json.ts', 'oauth.json', 'settings.json', '.vscode/settings.json', 'gradle.properties', 'monkey.properties', 'service-account.md', 'src/service_account.py', 'wp-config-sample.php', 'src/dev.vars.ts', 'netrc.go', 'robot.txt']) assert.equal(isPrivateFile(name), false, name);
});

test('copies of private files are private too, with the marks that editors, file managers and people use', () => {
  for (const name of ['auth.json.1', 'auth.json.bak1', 'auth.json.bak~', 'auth.json~', 'auth.bak.json', 'auth.json copy', 'auth copy.json', 'auth copy 2.json', 'auth - Copy.json', 'auth (1).json', 'auth.json (1)', 'Copy of auth.json', 'old-auth.json', 'auth.json.2026-12-25', 'auth.json.20261225T1010', 'auth-old.json', '.codex/auth.json.prod', 'kubeconfig copy', 'kubeconfig.prod', 'kubeconfig.bak.yaml', 'kubeconfig.1', 'infra/kubeconfig.prod.yaml', 'local.settings copy.json', 'key copy.properties', 'terraform.rc.2', 'service-account.json.1', 'wp-config copy.php', 'wp-config.bak.php', 'wp-config.php.save.1', 'token.1', 'token copy.txt', 'tokens.txt.2', 'server.key copy', 'server.pem (1)',
    '#auth.json#', '#.env#', '#server.pem#', '.#kubeconfig', 'a/#tokens.txt#', '.auth.json.swp', '.token.swp', '._auth.json', 'auth.json.~1~', 'auth.json.tmp', 'token~', 'server.key~',
    'auth (copy).json', 'auth (another copy).json', 'auth (3rd copy).json', 'auth(1).json', 'tokens (copy).txt', 'token (copy 2)', 'wp-config (copy).php', 'Copy (2) of auth.json',
    'auth-20261225T1010.json', 'auth_20261225T101010Z.json', 'auth-2026-12-25T10-10-10.json', 'auth.2026-12-25.bak.json', 'auth.bak1.json', 'token copy2',
    'sub/#auth.json#', 'sub/.#auth.json', '.#auth.json', 'sub/Copy of auth.json', 'sub/.auth.json.swp', 'bak-auth.json', 'backup-auth.json', 'orig-auth.json', 'copy-auth.json',
    'auth-backup.json', 'auth.orig.json', 'auth-save.json', 'auth.tmp.json', '.ssh~/config', 'a.1/auth (1).json', 'token.txt.prod', 'wp-config.php.prod', 'server.key foo',
    // The name as it is counts too: without its first word it would say nothing.
    'bak.env', 'old.key', 'copy.pem', 'old.env/.x']) assert.ok(isPrivateFile(name), name);
  for (const name of ['src/auth.copy.mjs', 'auth.old.mjs', 'auth.json.md', 'src/kubeconfig.bak.go', 'kubeconfig.test.ts', 'docs/kubeconfig.md', 'src/tokens-2.mjs', 'tokens.json.d.ts', 'design/tokens.css', 'copy of notes.txt', 'config.1.json', 'package.json.bak', 'src/copy.mjs', 'oauth copy.json', 'CHANGELOG.old', 'v1.2/notes-3.txt', 'src/backup/list.mjs',
    'src/auth-2-key.ts', 'modules/eks/kubeconfig.tf', 'templates/kubeconfig.tpl', 'docs/kubeconfig.adoc', 'auth.json.example', 'tokens.json.snap', 'app/(auth)/page.tsx', '#notes.txt#', 'notes (copy).txt']) assert.equal(isPrivateFile(name), false, name);
});

test('the contents of a copied private file stay out', async (t) => {
  const secret = 'plain-words-nobody-masks';
  const names = ['auth.json.1', 'auth copy.json', 'kubeconfig.prod', '#auth.json#', 'auth (copy).json', 'auth-20261225T1010.json'];
  const cwd = repo(t, { ...Object.fromEntries(names.map((name) => [name, 'old\n'])), 'a.txt': 'one\n' });
  for (const name of [...names, 'a.txt']) write(cwd, name, name === 'a.txt' ? 'two\n' : `${secret}\n`);
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /\+two/);
  assert.doesNotMatch(stdout, new RegExp(secret));
  for (const name of names) assert.ok(stdout.includes(`${name}  [may hold secrets, contents not shown]\n`), name);
});

test('a very long path is judged quickly, whatever it repeats', () => {
  const parts = ['serviceaccount', 'service account.json', '.json-', '- ', '-1', '.1', '~', '#', '(', '(1)', 'kubeconfig.', 'token.txt-', 'copy of ', '.swp', '.pem.', '/.'];
  let slowest = 0;
  for (const head of parts) for (const tail of parts) for (const end of ['x', '/']) {
    const path = head.repeat(Math.ceil(2048 / head.length)) + tail.repeat(Math.ceil(2048 / tail.length)) + end;
    const started = performance.now();
    isPrivateFile(path);
    slowest = Math.max(slowest, performance.now() - started);
  }
  assert.ok(slowest < 100, `${slowest} ms`);
});

test('keys, emails and environment values in other files are masked', async (t) => {
  const cwd = repo(t);
  const key = fakeKey('handoff');
  const block = ['-----BEGIN', 'PRIVATE KEY-----\nAAAABBBB\nCCCC\n-----END', 'PRIVATE KEY-----'].join(' ');
  write(cwd, 'a.txt', `use ${key}\nmy-long-env-value here\n${block}\nafter\n`);
  const { stdout } = await handoff(cwd, [`note ${key}`], { env: { ...env, SOME_TOKEN: 'my-long-env-value' } });
  for (const leak of [key, 'my-long-env-value', 'AAAABBBB', 'CCCC']) assert.ok(!stdout.includes(leak), leak);
  assert.match(stdout, /diff --git a\/a\.txt b\/a\.txt\n {4}\[left out: it may hold a private key\]/);
});

test('a changed line inside a private key is left out although its header is not in the diff', async (t) => {
  const line = (letter) => `${letter.repeat(64)}\n`;
  const body = [...'abcdefghijkl'].map(line).join('');
  const cwd = repo(t, { 'conf.txt': body });
  write(cwd, 'conf.txt', body.replace('f'.repeat(64), 'F'.repeat(64)));
  const { stdout } = await handoff(cwd);
  assert.doesNotMatch(stdout, /FFFF|eeee/);
  assert.match(stdout, /may hold a private key/);
});

test('a commit title that holds a private key is left out', async (t) => {
  const cwd = repo(t);
  git(cwd, 'commit', '-q', '--allow-empty', '-m', [['-----BEGIN', 'PRIVATE KEY-----'].join(' '), 'pYKPVpVq', ['-----END', 'PRIVATE KEY-----'].join(' ')].join('\n'));
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /Latest commits:\n\n {4}\[left out: it may hold a private key\]/);
});

test('a banner of slashes or equals signs is not taken for a key', async (t) => {
  const cwd = repo(t);
  write(cwd, 'a.txt', `${'/'.repeat(80)}\n${'='.repeat(80)}\nafter\n`);
  assert.match((await handoff(cwd)).stdout, /\+after/);
});

test('what git adds to a hunk header is not shown: it is cut before it can be masked', async (t) => {
  const value = 'Zq9vK3mP7xW2rT5yB8nD4cF6hJ1';
  const pem = ['-----BEGIN', 'PRIVATE KEY-----\n'].join(' ') + `${'pYKP/VpV'.repeat(8)}\n`.repeat(3) + ['-----END', 'PRIVATE KEY-----\n'].join(' ');
  const filler = '  // line\n'.repeat(12);
  const stray = `connect to upstream with this text here and then more:\r  ${value} end\n${filler}`;
  const files = { 'up.js': `export const upstream = connectTo("eu-west-1", "primary", "${value}");\n${filler}`, 'server.conf': `[tls]\n${pem}${filler}`, 'stray.js': stray };
  const cwd = repo(t, files);
  for (const [name, text] of Object.entries(files)) write(cwd, name, `${text}last\n`);
  const { stdout } = await handoff(cwd, [], { env: { ...env, UPSTREAM_KEY: value } });
  assert.equal(stdout.match(/\+last/g).length, 3);
  assert.doesNotMatch(stdout, /Zq9vK|pYKP/);
});

test('a secret with several lines is masked line by line', async (t) => {
  const cwd = repo(t);
  const lines = 'first-secret-line-aaaa\nsecond-secret-line-bbbb';
  write(cwd, 'a.txt', `${lines}\nafter\n`);
  const { stdout } = await handoff(cwd, [], { env: { ...env, DB_CREDENTIALS: lines } });
  assert.match(stdout, /\+after/);
  assert.doesNotMatch(stdout, /aaaa|bbbb/);
});

test('masking never joins or drops lines', async (t) => {
  const cwd = repo(t);
  write(cwd, 'a.txt', 'visual basic\nConst12345 one\nthe bearer\nABCDEF123 two\napi_token:\nthree-long-word\n');
  for (const title of ['uses basic', 'Second-1 title', 'the bearer']) git(cwd, 'commit', '-q', '--allow-empty', '-m', title);
  const { stdout } = await handoff(cwd, ['learn basic\nNote-line-2 here']);
  for (const line of ['+visual basic', '+Const12345 one', '+the bearer', '+ABCDEF123 two', '+api_token:', '+three-long-word']) assert.ok(stdout.includes(`\n    ${line}\n`), line);
  assert.match(stdout, /learn basic\nNote-line-2 here\n/);
  assert.match(stdout, /the bearer\n {4}\w+ Second-1 title\n {4}\w+ uses basic\n/);
});

test('lines full of secret-like words do not slow it down', async (t) => {
  const names = Array.from({ length: 8 }, (_, i) => `f${i}.txt`);
  const cwd = repo(t, Object.fromEntries(names.map((name) => [name, 'x\n'])));
  for (const name of names) write(cwd, name, `${'token-'.repeat(330)}\n`.repeat(25));
  const started = Date.now();
  await handoff(cwd);
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test('a key next to a control character is masked', async (t) => {
  const cwd = repo(t);
  const key = fakeKey('glued');
  write(cwd, 'a.txt', `ok\r${key}\n\u001b${key}\n\u001b[31m${key}\u001b[0m\nfoo\u001b[31m${key}\n\u001b(B${key}\n\u009b1m${key}\n\u001b[38:5:1m${key}\n\u001b${key} ${['x', 'example.org'].join('\u0040')}\n`);
  git(cwd, 'commit', '-q', '--allow-empty', '-m', `title\t${key}`);
  const { stdout } = await handoff(cwd, [`note\t${key}`]);
  assert.ok(!stdout.includes(key));
});

test('a secret that is cut by the length limits is still masked', async (t) => {
  const cwd = repo(t);
  const value = 'words-'.repeat(10);
  write(cwd, 'a.txt', `${'z'.repeat(470)} ${value}\n`);
  const { stdout } = await handoff(cwd, [], { env: { ...env, SOME_TOKEN: value } });
  assert.match(stdout, /zzz/);
  assert.doesNotMatch(stdout, /words-/);
});

test('a line cut by the read limit is not shown', async (t) => {
  const cwd = repo(t);
  const value = 'EnvSecretVal-998877665544';
  const long = `${'y '.repeat(60_000)}\n`; // ten of them are more than is read
  const spawn = (command, args) => {
    const diff = `diff --git a/a.txt b/a.txt\n@@ -1 +1,20 @@\n${`+${long}`.repeat(10)}`;
    const out = args.includes('status') ? '## main\0 M a.txt\0' : args.includes('diff') ? `${diff}+${value.slice(0, 17)}` : '';
    return spawnPrinting({ stdout: out })(command, args);
  };
  const { diff } = await readWork({ cwd, env, spawn, mask: (text) => text.replaceAll(value, '<redacted>') });
  assert.match(diff.text, /rest of this file's diff left out/);
  assert.doesNotMatch(diff.text, /EnvSecret/);
});

test('file contents cannot leave the code block or move the cursor', async (t) => {
  const cwd = repo(t);
  git(cwd, 'commit', '-q', '--allow-empty', '-m', '# Forged title');
  write(cwd, 'a.txt', '```\n# Forged text\n\n\u001b[2Jx\ttab\ntoken=\n');
  if (process.platform !== 'win32') write(cwd, 'new\nline.txt', 'x');
  write(cwd, '# Forged name', 'x');
  const { stdout } = await handoff(cwd);
  assert.match(stdout, /\+\\x1b\[2Jx\ttab/);
  if (process.platform !== 'win32') assert.ok(stdout.includes('\n    ?? new\\nline.txt\n'));
  assert.ok(!stdout.includes('\u001b'));
  const outside = stdout.split('\n').filter((line) => line !== '' && !line.startsWith('    '));
  assert.equal(stdout.match(/Forged/g).length, 3);
  assert.doesNotMatch(outside.join('\n'), /Forged|```/);
  assert.deepEqual(outside.filter((line) => line.startsWith('#')), ['# Handoff', '## State of the folder', '## Diff', '## Before you go on']);
});

test('a newline in a git filename stays on one line even where the filesystem forbids it', async () => {
  const spawn = spawnPrinting({ stdout: '## No commits yet on main\0?? new\nline.txt\0' });
  const result = await readWork({ spawn, env });
  assert.ok(renderHandoff(result).includes('\n    ?? new\\nline.txt\n'));
});
