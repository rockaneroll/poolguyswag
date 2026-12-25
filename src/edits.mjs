/**
 * File edits in one-shot runs.
 *
 * `exec` starts a CLI with nobody there to answer its permission prompts, so
 * a CLI that asks before it edits a file refuses instead. `--allow-edits` adds
 * the option the vendor documents for allowing file edits, for that one run.
 * It is never added on its own, and only to the built-in templates below: a
 * `command` set on a pool in the config file, and any other template, run
 * exactly as written.
 */
import { commandFor } from './probes/common.mjs';

/** Built-in template -> the CLI's name, the option, the template with it, and what else to say. */
const EDITABLE = new Map([
  ['claude -p {task}', { name: 'claude', option: '--permission-mode acceptEdits', template: 'claude --permission-mode acceptEdits -p {task}' }],
  ['codex exec {task}', {
    name: 'codex', option: '--sandbox workspace-write', template: 'codex exec --sandbox workspace-write {task}',
    caution: '; a Codex permission profile, with its deny rules, is not used in this run',
  }],
  ['gemini -p {task}', { name: 'gemini', option: '--approval-mode auto_edit', template: 'gemini --approval-mode auto_edit -p {task}' }],
  ['copilot -p {task}', { name: 'copilot', option: '--allow-tool=write', template: 'copilot --allow-tool=write -p {task}' }],
]);

/** The edit option of the pool's command. Not pool.command: collectPools fills that in for every pool. */
function editable(pool, config) {
  const own = config.pools?.some((entry) => entry.id === pool.id && entry.command);
  return own ? undefined : EDITABLE.get(commandFor(pool, config.commands));
}

/**
 * @param {object} pool  The chosen pool.
 * @param {object} config  The effective config.
 * @returns {string|undefined} Its command template with the edit option, or unchanged when there is none to add.
 */
export const withEdits = (pool, config) => editable(pool, config)?.template ?? commandFor(pool, config.commands);

const READ_ONLY_TYPES = ['review', 'research'];

/**
 * What exec says about file edits before it runs (or dry-runs) a command.
 * @param {object} pool  The chosen pool.
 * @param {object} config  The effective config.
 * @param {{ type?: string, allowEdits?: boolean }} [options]
 * @returns {string|undefined} undefined when there is nothing to say
 */
export function editNotice(pool, config, { type, allowEdits = false } = {}) {
  if (!commandFor(pool, config.commands)) return undefined;
  const known = editable(pool, config);
  if (allowEdits) {
    return known
      ? `note: --allow-edits lets ${known.name} change files without asking (${known.option})${known.caution ?? ''}`
      : 'note: --allow-edits does not change this command; it only works with the built-in claude, codex, gemini and copilot commands';
  }
  if (!known || READ_ONLY_TYPES.includes(type)) return undefined;
  return `note: ${known.name} may refuse to edit files in this run, because nobody is there to approve; --allow-edits lets it`;
}
