
// Browser stand-in for node:os: the core modules import these names at load time but never call them on the paths the site uses.

export const EOL = '\n';

// Empty tables, so a lookup such as constants.signals.SIGINT reads undefined instead of throwing.
export const constants = Object.freeze({
  signals: Object.freeze({}),
  errno: Object.freeze({}),
  priority: Object.freeze({}),
});

/** @returns {string} a placeholder; there is no home directory in the browser. */
export function homedir() {
  return '~';
}

export function tmpdir() {
  throw new Error('tmpdir is not available in the browser');
}

export function platform() {
  throw new Error('platform is not available in the browser');
}
