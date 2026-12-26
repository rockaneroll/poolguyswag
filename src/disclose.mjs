import { basename } from 'node:path';
import { formatCommand, maskArgv } from './command.mjs';
import { maskAsPrinted } from './redact.mjs';

/**
 * Format a user-supplied value for an error message without echoing
 * arbitrary text: only short, plain identifiers are shown.
 *
 * @param {unknown} value  The user-supplied value.
 * @returns {string} The value in double quotes, or '(value not shown)'.
 */
export function shownValue(value) {
  // Never echoes the value, whatever it is.
  void value;
  return '(value not shown)';
}

/**
 * Build the view of a plan() decision that is safe to print. The view always
 * has taskLength and commandName; unless showTask is true the task text, the
 * command line and its argv are removed. The input decision is not mutated.
 *
 * @param {object} decision  A decision returned by plan().
 * @param {object} [options]
 * @param {boolean} [options.showTask]  Keep task, command and argv (default false).
 * @param {(value: any) => any} [options.mask]  Hides secrets in task, argv and command.
 * @returns {object} A shallow copy of the decision.
 */
export function disclose(decision, { showTask = false, mask } = {}) {
  const { argv } = decision;
  let taskLength = 0;
  if (typeof decision.task === 'string') taskLength = decision.task.length;
  else if (typeof decision.taskLength === 'number') taskLength = decision.taskLength;
  let commandName = null;
  if (Array.isArray(argv) && argv.length > 0) commandName = basename(String(argv[0]));
  else if (typeof decision.commandName === 'string') commandName = decision.commandName;
  const view = { ...decision, taskLength, commandName };
  if (showTask !== true) {
    delete view.task;
    delete view.command;
    delete view.argv;
  } else if (mask) {
    if (typeof view.task === 'string') view.task = maskAsPrinted(view.task, mask);
    if (Array.isArray(argv)) {
      view.argv = maskArgv(argv, mask);
      view.command = formatCommand(view.argv);
    }
  }
  return view;
}

/**
 * Returns a copy of the pools array that is safe to print: unless showTask
 * is true, every string command template is replaced by its command name.
 * @param {object[]} pools
 * @param {{ showTask?: boolean }} [options]
 * @returns {object[]}
 */
export function disclosePools(pools, { showTask = false } = {}) {
  if (showTask === true) return [...pools];
  return pools.map((pool) => {
    if (typeof pool.command !== 'string') return { ...pool };
    const { command, ...rest } = pool;
    return { ...rest, commandName: basename(command.trim().split(/\s+/)[0]) };
  });
}
