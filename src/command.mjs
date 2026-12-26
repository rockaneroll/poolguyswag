/**
 * Command templates -> argv.
 *
 * A template such as "claude -p {task}" is split on whitespace and the task
 * text replaces the "{task}" word as ONE argument. No shell is ever involved,
 * so nothing in the task (quotes, `$(...)`, `;`, newlines) can be interpreted.
 * Templates have no quoting rules of their own: when a command needs fancier
 * arguments, point the template at a small wrapper script.
 */

export const TASK_PLACEHOLDER = '{task}';

/**
 * Build the argument vector for a template.
 * @param {string|undefined} template  e.g. "codex exec {task}"
 * @param {string} task                Inserted verbatim as a single argument.
 * @returns {string[]|null} null when the template is unusable: missing, without
 *          a "{task}" word, or with "{task}" as the program name (the task
 *          must never decide which program runs).
 */
export function buildArgv(template, task) {
  if (typeof template !== 'string' || typeof task !== 'string') return null;
  const words = template.trim().split(/\s+/).filter(Boolean);
  if (words[0] === TASK_PLACEHOLDER || !words.includes(TASK_PLACEHOLDER)) return null;
  return words.map((word) => (word === TASK_PLACEHOLDER ? task : word));
}

const SAFE_WORD_RE = /^[A-Za-z0-9_/:=.,@%+-]+$/;

/** Quote one argument for display so the line can be pasted into a POSIX shell. */
export function shellQuote(word) {
  const text = String(word);
  return SAFE_WORD_RE.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * argv -> one copy-pasteable command line. Display only: exec spawns the argv itself.
 * `mask` hides secrets in each argument before it is quoted: quoting rewrites a "'"
 * inside an argument, and a secret around it would no longer be recognised.
 */
export function formatCommand(argv, mask = (word) => word) {
  return argv.map((word) => shellQuote(mask(word))).join(' ');
}
