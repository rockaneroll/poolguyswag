/**
 * The command-line contract: exit codes, the flags each command accepts, and
 * a small hand-rolled parser (no dependencies).
 *
 *   poolguyswag <command> [options] [--] [task words…]
 *
 * Flags may be written "--name value" or "--name=value". Everything after a
 * bare "--" is positional, which is how a task that starts with "-" is passed.
 */

export const EXIT = Object.freeze({
  OK: 0,
  ERROR: 1, // config problem, refused or failed run
  USAGE: 2, // unknown flag, bad value, missing task
  NO_POOL: 3, // plan / exec found no eligible pool
});

/** A mistake on the command line. `command` (if known) picks the help hint. */
export class UsageError extends Error {
  constructor(message, command) {
    super(message);
    this.name = 'UsageError';
    this.command = command;
  }
}

const BOOL = 'boolean';
const TEXT = 'string';
const COMMON = { help: BOOL, version: BOOL, 'no-color': BOOL };
const DATA = { demo: BOOL, config: TEXT };
const ROUTING = { ...DATA, type: TEXT, complexity: TEXT, pool: TEXT, 'allow-payg': BOOL, 'allow-reserve': BOOL, 'allow-edits': BOOL, handoff: BOOL, json: BOOL, 'show-task': BOOL };

/** Flags per command: name -> "boolean" (no value) or "string" (takes one value). */
export const COMMAND_FLAGS = Object.freeze({
  budget: { ...COMMON, ...DATA, pool: TEXT, json: BOOL, acp: BOOL, jsonrpc: BOOL, 'show-task': BOOL },
  plan: { ...COMMON, ...ROUTING },
  exec: { ...COMMON, ...ROUTING, 'dry-run': BOOL, yes: BOOL, expect: TEXT, 'trust-project-config': BOOL },
  handoff: { ...COMMON },
  watch: { ...COMMON, ...DATA, interval: TEXT, bell: BOOL, type: TEXT, complexity: TEXT, pool: TEXT },
  statusline: { ...COMMON, ...DATA, refresh: BOOL },
  skill: { ...COMMON, print: BOOL, install: TEXT, dest: TEXT, force: BOOL },
  mcp: { ...COMMON, ...DATA },
  acp: { ...COMMON, ...DATA },
  completion: { ...COMMON },
  help: { ...COMMON },
});

const SHORT_FLAGS = Object.freeze({ '-h': '--help', '-V': '--version', '-v': '--version', '-y': '--yes', '-n': '--dry-run' });

/** Levenshtein distance, for "did you mean" hints. */
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** " (did you mean "x"?)" for the closest candidate within two edits, else "". */
export function didYouMean(word, candidates) {
  const [best] = candidates
    .map((candidate) => ({ candidate, distance: editDistance(word, candidate) }))
    .filter(({ distance }) => distance <= 2)
    .sort((a, b) => a.distance - b.distance);
  return best ? ` (did you mean \`${best.candidate}\`?)` : '';
}

const HIDDEN_OPTION = '(option not shown)';

function flagLabel(token) {
  const head = String(token).split('=')[0];
  return /^--?[A-Za-z0-9][A-Za-z0-9-]{0,40}$/.test(head) ? `"${head}"` : HIDDEN_OPTION;
}

function unknownCommandMessage(command) {
  const word = String(command);
  if (typeof word !== 'string') return 'unknown command';
  return 'unknown command' + didYouMean(word, Object.keys(COMMAND_FLAGS));
}

function unknownFlag(token, name, command) {
  const label = flagLabel(token);
  const owners = Object.keys(COMMAND_FLAGS).filter((other) => name && Object.hasOwn(COMMAND_FLAGS[other], name));
  if (owners.length > 0) return new UsageError(`option only applies to: ${owners.join(', ')}`, command);
  const known = Object.keys(COMMAND_FLAGS[command ?? 'help']).map((flag) => `--${flag}`);
  const where = command ? ` for "${command}"` : '';
  const hint = label === HIDDEN_OPTION ? '' : didYouMean(String(token).split('=')[0], known);
  return new UsageError(`unknown option${where}${hint}`, command);
}

/**
 * Parse argv (without "node" and the script path).
 * The command is the first word that is not an option. `--help` anywhere wins
 * and skips validation, so help is always reachable.
 * @param {string[]} argv
 * @returns {{ command: string|undefined, flags: Record<string, string|boolean>, positionals: string[] }}
 * @throws {UsageError}
 */
export function parseArgs(argv = []) {
  const tokens = argv.map(String);
  const end = tokens.indexOf('--');
  const head = end === -1 ? tokens : tokens.slice(0, end);
  const tail = end === -1 ? [] : tokens.slice(end + 1);
  const commandIndex = head.findIndex((token) => !token.startsWith('-'));
  const command = commandIndex === -1 ? undefined : head[commandIndex];
  const rest = head.filter((_, index) => index !== commandIndex);

  if (command !== undefined && !Object.hasOwn(COMMAND_FLAGS, command)) {
    throw new UsageError(unknownCommandMessage(command));
  }
  if (rest.some((token) => token === '--help' || token === '-h')) {
    return { command, flags: { help: true }, positionals: rest.filter((token) => !token.startsWith('-')) };
  }

  const spec = COMMAND_FLAGS[command ?? 'help'];
  const flags = {};
  const positionals = [];
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    const written = equals === -1 ? token : token.slice(0, equals);
    const inline = equals === -1 ? undefined : token.slice(equals + 1);
    const long = SHORT_FLAGS[written] ?? written;
    const name = long.startsWith('--') ? long.slice(2) : undefined;
    if (!name || !Object.hasOwn(spec, name)) throw unknownFlag(token, name, command);
    if (spec[name] === BOOL) {
      if (inline !== undefined) throw new UsageError(`option "--${name}" does not take a value`, command);
      flags[name] = true;
      continue;
    }
    const value = inline ?? rest[(i += 1)];
    if (value === undefined || value === '' || (inline === undefined && value.startsWith('--'))) {
      throw new UsageError(`option "--${name}" needs a value`, command);
    }
    flags[name] = value;
  }
  return { command, flags, positionals: [...positionals, ...tail] };
}
