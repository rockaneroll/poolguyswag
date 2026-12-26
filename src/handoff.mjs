/**
 * Handoff: what the next coding agent needs to go on with unfinished work.
 *
 * pgs cannot read the conversation of the agent that worked before, so this
 * collects what git shows: the branch, recent commits, changed files and the
 * uncommitted diff. The caller's note adds what was done and is left.
 *
 * A diff is only asked for one file at a time, and only for a file that was
 * changed in place and whose name does not say "secret". New, renamed, copied
 * and deleted files are listed by name, so a private file cannot show its
 * contents under another name. Text is masked before it is cut or escaped:
 * half of a key, or one glued to an escape, would no longer be recognised.
 */
import { MAX_OUTPUT_CHARS, runCommand } from './probes/proc.mjs';
import { safeText } from './safe-text.mjs';

const MAX_COMMITS = 5;
const MAX_FILES = 50;
const MAX_DIFF_CHARS = 20_000;
const MAX_FILE_DIFF_CHARS = 5_000;
const MAX_LINE_CHARS = 500;
const MAX_NAME_CHARS = 200;
/** Longer lines and more text than this are not even masked: nothing of them is shown. */
const MAX_RAW_LINE_CHARS = 2_000;
const MAX_RAW_CHARS = 50_000;

/** Any folder or file on the path counts. Too many is the safe side: they are still listed by name. */
const PRIVATE_FILE = new RegExp(`(^|/)(${[
  '(\\.(env|dev\\.vars|npmrc|pypirc|pgpass|dockercfg|s3cfg|boto|databrickscfg|terraformrc|my(login)?\\.cnf)|[._]netrc)[^/]*', '\\.(aws|docker|gnupg|kube|ssh)', '[^/]*id_(rsa|dsa|ecdsa|ed25519)[^/]*',
  '[^/]*\\.(env|pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|tfvars|tfstate)([.~_ -][^/]*)?',
  '[^/]*(secret|credential|passw(or)?d|passphrase|vault[_-]?pass|(api|private|access|signing|deploy|ssh|master|encryption|auth|client)[ _-]?key)[^/]*',
  '[^/]*creds([^a-z/][^/]*)?', '[^/]*tokens?(\\.(txt|json|ya?ml|toml|ini|cfg|conf|csv))?$',
  'wp-config\\.php([.~_ -][^/]*)?', 'ssh_host_[^/]*key[^/]*',
].join('|')})(/|$)`, 'i');
/**
 * File names that are private whatever comes after them, such as `kubeconfig.prod`, unless it is
 * source code, a template or a text about it: `kubeconfig.go`. Tested on the last part of the path.
 */
const PRIVATE_NAME = /^(auth\.json|local\.settings\.json|(key|keystore|signing)\.properties|terraform\.rc|(?=.*service[ _-]?account).*\.json|.*tokens?\.(txt|json|ya?ml|toml|ini|cfg|conf|csv)|.*kubeconfig)([.~_ -].*)?$/is;
const SOURCE_FILE = /\.([cm]?[jt]sx?|go|py|rb|rs|java|kt|scala|swift|dart|cs|c|cc|h|hpp|cpp|php|sh|bash|bats|ps1|lua|nix|tf|proto|vue|svelte|mdx?|rst|adoc|html|css|svg|snap|tpl|j2|hbs|example|sample|template)$/i;
/** What editors and file managers put before the name of a copy: `#auth.json#`, `.auth.json.swp`, `Copy of auth.json`, `old-auth.json`. */
const COPY_START = /(^|\/)(\.?#|\._|\.(?=[^/]*\.sw[a-p]$)|copy (\(\d+\) )?of |(bak|backup|old|orig|copy)[._ -])/gi;
/** And after it, before or after the extension: `auth.bak.json`, `auth (copy).json`, `auth-20261225T1010.json`, `token.1`. */
const COPY_MARK = /([.~_ -]{1,3}((bak|backup|old|orig|save|copy)\d*|tmp|sw[a-p]|\d[\dtz:]*)|[.~_ -]{0,3}\([^()/]*\))(?=[.~#_ /(-]|$)/gi;
/** Only marks at the end of a name or its extension go, so `auth-2-key` does not turn into `auth-key`. A path has no NUL of its own. */
const LAST_MARKS = /\0+(?=[.~#/]|$)/g;
const COPY_END = /[~#]{1,3}(?=\/|$)/g;
/** A key's header, or a line of nothing but base64: the header may be outside the hunk. Lines like ===== are not keys. */
const KEY_TEXT = /PRIVATE KEY|^[ +-][ \t]*(?=[+/=]*[A-Za-z0-9])[A-Za-z0-9+/=]{60,}[ \t\r]*$/m;
const TERMINAL_CODE = /(\u001b\[|\u009b)[0-9:;?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]/g;

/** True for files that usually hold secrets, by name (.env, *.pem, "credentials" and the like), and for copies of them. */
export const isPrivateFile = (path) => [path, path.replace(COPY_START, '$1').replace(COPY_MARK, '\0').replace(LAST_MARKS, '').replace(COPY_END, '')].some((name) => {
  const last = name.slice(name.lastIndexOf('/') + 1);
  return PRIVATE_FILE.test(name) || (PRIVATE_NAME.test(last) && !SOURCE_FILE.test(last));
});

const isPrivate = ({ path, from }) => isPrivateFile(path) || (from !== undefined && isPrivateFile(from));
const isTracked = ({ code }) => code !== '??';
/** Changed in place, staged or not. */
const isEdited = ({ code }) => /^(M[ M]| M)$/.test(code);
/** New, renamed, copied or deleted, and not in a merge conflict. */
const isByName = ({ code }) => /[?ARCD]/.test(code) && !/U|AA|DD/.test(code);

/** The folder cannot be summarised; the message says why. */
export class HandoffError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HandoffError';
  }
}
/** git ran and said no, for example because it may not read a file. */
class GitError extends HandoffError {}

/** Settings that would start other programs, write the index or change the output are overruled. */
const GIT_ARGS = ['--no-pager', ...['core.fsmonitor=false', 'core.quotePath=false', 'log.showSignature=false', 'diff.autoRefreshIndex=false'].flatMap((setting) => ['-c', setting])];
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' };
const DIFF_ARGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--no-relative', '--submodule=short', '--ignore-submodules=dirty'];

function gitRunner({ cwd, env = {}, spawn, timeoutMs = 10_000 }, mask) {
  return async (...args) => {
    let result;
    try {
      result = await runCommand('git', [...GIT_ARGS, ...args], { cwd, env: { ...env, ...GIT_ENV }, spawn, timeoutMs });
    } catch (error) {
      if (error?.code === 'ENOENT') throw new HandoffError('git is not installed, or this folder no longer exists');
      throw new HandoffError(`git ${args[0]} failed: ${error.message}`);
    }
    if (result.code === 0) return result.stdout;
    if (/not a git repository/i.test(result.stderr)) throw new HandoffError('this folder is not a git repository, so there is nothing to sum up');
    throw new GitError(`git ${args[0]} failed: ${safeText(mask(result.stderr.trim()).slice(0, 200)) || (result.signal ?? `exit code ${result.code}`)}`);
  };
}

/** `git status --porcelain=v1 -z --branch`: entries end in NUL, a rename is followed by its old path. */
export function parseStatus(text) {
  const parts = text.split('\0');
  parts.pop(); // empty, or cut off
  const files = [];
  let branch;
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].startsWith('## ')) {
      branch = parts[i].slice(3);
    } else {
      const file = { code: parts[i].slice(0, 2), path: parts[i].slice(3) };
      if (/[RC]/.test(file.code)) file.from = parts[i += 1];
      files.push(file);
    }
  }
  return { branch, files, more: text.length >= MAX_OUTPUT_CHARS };
}

/** A color code next to a secret can hide it from the mask, so a line is judged with a space in its place. */
function maskLine(line, mask) {
  const first = mask(line);
  const plain = first.replace(TERMINAL_CODE, ' ');
  const masked = mask(plain);
  return masked === plain ? first : masked;
}
/** Line by line: a rule that reads over a line end would swallow the next line. */
const maskLines = (text, mask) => text.split('\n').map((line) => maskLine(line, mask)).join('\n');

/** `text` up to `max` characters, cut at a line end. */
function cutLines(text, max) {
  if (text.length <= max) return { text, cut: false };
  return { text: text.slice(0, text.lastIndexOf('\n', max) + 1), cut: true };
}

/** One line for display: masked, escaped, not longer than `max`. */
function shortLine(text, max, mask) {
  if (text.length > MAX_RAW_LINE_CHARS) return `[${text.length} characters, left out]`;
  if (/PRIVATE KEY/.test(text)) return '[left out: it may hold a private key]';
  const shown = safeText(maskLines(text, mask));
  return shown.length > max ? `${shown.slice(0, max)} [cut]` : shown;
}

/** Repository text goes into indented blocks: nothing in it can end the block or become a heading. */
const block = (lines) => ['', ...lines.map((line) => `    ${line}`), ''];

/** What may be shown of one file's diff. */
function shortenDiff(raw, mask) {
  // git adds the last matching line above a hunk, cut to 80 bytes: half a key is not recognised as one.
  // A last line cut by the read limit is dropped for the same reason, unless it is so long that nothing of it shows.
  const end = raw.lastIndexOf('\n') + 1;
  const whole = raw.length >= MAX_OUTPUT_CHARS && raw.length - end <= MAX_RAW_LINE_CHARS ? raw.slice(0, end) : raw;
  const diff = whole.split('\n').map((line) => line.replace(/^(@@ -\S+ \+\S+ @@)[^]*$/, '$1')).join('\n');
  const name = diff.slice(0, diff.indexOf('\n') + 1);
  if (KEY_TEXT.test(diff)) return { text: `${shortLine(name.trimEnd(), MAX_LINE_CHARS, mask)}\n[left out: it may hold a private key]\n`, cut: false };
  const body = cutLines(diff.split('\n').map((line) => (line.length > MAX_RAW_LINE_CHARS ? `${line[0]}[line of ${line.length - 1} characters left out]` : line)).join('\n'), MAX_RAW_CHARS);
  // Windows line ends are shown where only some lines have them; if all do, once is enough.
  const shownLines = body.text.slice(body.text.indexOf('\n@@ ')).split('\n').filter((line) => /^[ +-]/.test(line));
  const allCr = shownLines.length > 0 && shownLines.every((line) => line.endsWith('\r'));
  const lines = maskLines(body.text, mask).split('\n').map((line) => {
    const shown = (allCr ? line.replace(/\r$/, '') : line).split('\t').map(safeText).join('\t');
    return shown.length > MAX_LINE_CHARS ? `${shown.slice(0, MAX_LINE_CHARS)} [line cut]` : shown;
  });
  const short = cutLines(lines.join('\n'), MAX_FILE_DIFF_CHARS);
  const cut = body.cut || short.cut || raw.length >= MAX_OUTPUT_CHARS;
  const notes = `${allCr ? '[every line shown ends in CR LF]\n' : ''}${cut ? "[rest of this file's diff left out]\n" : ''}`;
  return { text: short.text + notes, cut };
}

/** File by file, so that a very long one cannot push the others out. `missing`: changed files without a diff. */
async function readDiffs(git, files, mask) {
  const out = { text: '', cut: false, missing: [] };
  const ifRefused = (error) => {
    if (!(error instanceof GitError)) throw error;
    out.refused ??= shortLine(error.message, MAX_NAME_CHARS, mask);
    return '';
  };
  let room = MAX_DIFF_CHARS;
  for (const file of files) {
    // No diff: a merge conflict, a staged change that was undone, a name that is not UTF-8, a file git may not read.
    const diff = room > 0 && isEdited(file) ? await git('diff', 'HEAD', ...DIFF_ARGS, '--', `:(top,literal)${file.path}`).catch(ifRefused) : '';
    const short = diff && shortenDiff(diff, mask);
    if (short) room -= block(short.text.split('\n')).join('\n').length;
    if (!short || room < 0) {
      out.missing.push(file);
      continue;
    }
    out.cut ||= short.cut;
    out.text += short.text;
  }
  return out;
}

/** The first ones, and how many more there are. */
const listed = (files, show) => [...files.slice(0, MAX_FILES).map(show), ...(files.length > MAX_FILES ? [`[${files.length - MAX_FILES} more]`] : [])];

/**
 * Read the state of the git repository around `cwd`. Names, titles and diffs
 * come back masked, escaped and shortened, ready to print.
 * @param {{ cwd: string, env?: object, spawn?: Function, timeoutMs?: number, withDiff?: boolean, mask?: (text: string) => string }} options
 * @returns {Promise<{ files: object[], more: boolean, status: string[], commits: string[], diff?: { text: string, cut: boolean, missing: string[], refused?: string } }>}
 * @throws {HandoffError} When there is no git, no repository, or git fails.
 */
export async function readWork({ withDiff = true, mask = String, ...options }) {
  const git = gitRunner(options, mask);
  const { branch = 'unknown', files, more } = parseStatus(await git('status', '--porcelain=v1', '-z', '--branch', '--untracked-files=normal', '--find-renames', '--ignore-submodules=dirty'));
  const born = !/^(No commits yet|Initial commit) on /.test(branch);
  const commits = born ? (await git('log', `-${MAX_COMMITS}`, '--format=%h %s', '--no-color')).split('\n').filter(Boolean) : [];
  const name = (text) => shortLine(text, MAX_NAME_CHARS, mask);
  const diff = withDiff && born ? await readDiffs(git, files.filter((file) => !isByName(file) && !isPrivate(file)), mask) : undefined;
  const line = (file) => `${file.code} ${file.from === undefined ? '' : `${name(file.from)} -> `}${name(file.path)}${isPrivate(file) ? '  [may hold secrets, contents not shown]' : ''}`;
  return {
    files,
    more,
    status: [`## ${name(branch)}`, ...files.slice(0, MAX_FILES).map(line)],
    commits: commits.map(name),
    ...(diff ? { diff: { ...diff, missing: listed(diff.missing, (file) => name(file.path)) } } : {}),
  };
}

/** Works from any folder of the repository, with the paths as listed. */
const DIFF_HINT = "git diff HEAD -- ':/<file>'";

/**
 * The summary, as Markdown, addressed to the agent that takes over.
 * @param {Awaited<ReturnType<typeof readWork>>} work
 * @param {{ note?: string }} [options]
 */
export function renderHandoff({ files, more, status, commits, diff }, { note } = {}) {
  const out = ['# Handoff', '', 'This work was started in another coding agent. Its conversation and the files it', 'read are not included: this summary holds only the note and what git shows for', 'this repository. Not part of it: changes inside submodules, stashes, and whether a', 'merge or rebase is in progress.', ''];
  if (note) out.push('## Note', '', ...note.split('\n').map(safeText), '');
  out.push('## State of the folder', '');
  const count = `${files.length}${more ? ' or more' : ''}`;
  out.push(files.length === 0 ? 'No uncommitted changes.' : `Uncommitted changes (${count}), with paths from the top of the repository:`, ...block(status));
  if (files.length > MAX_FILES || more) out.push(`Only the first ${Math.min(files.length, MAX_FILES)} are listed: run \`git status --short --untracked-files=normal\` for the rest.`, '');
  if (commits.length > 0) out.push('Latest commits:', ...block(commits));
  if (diff?.text) {
    out.push('## Diff', '', 'Of files that were changed in place. For new, renamed and deleted files see the', `list above.${diff.cut ? ` Shortened: run \`${DIFF_HINT}\` for all of a file.` : ''}`, ...block(diff.text.replace(/\n$/, '').split('\n')));
  }
  if (diff?.missing.length > 0) out.push('These files changed too, but their diff is not shown here:', ...block(diff.missing), ...(diff.refused ? ['One reason:', ...block([diff.refused])] : []));
  const first = commits.length > 0 && files.some((file) => isTracked(file) && !isPrivate(file)) ? `Read the changed files first, and \`${DIFF_HINT}\` for what changed.` : 'Read the files that matter first.';
  out.push('## Before you go on', '', first, 'Do not undo or restart work that is already there. If the next step is not clear', 'from this, ask.');
  return out.join('\n');
}

/** The task for the next agent, followed by the summary without the diff: it runs in the same folder. */
export async function withHandoff(task, options) {
  return `${task}\n\n${renderHandoff(await readWork({ ...options, withDiff: false }))}`;
}
