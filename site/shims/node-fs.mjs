
// Browser stand-in for node:fs: the core modules import these names at load time but never call them on the paths the site uses.

export const constants = Object.freeze({});

/** @returns {boolean} always false: the browser has no filesystem to look at. */
export function existsSync() {
  return false;
}

export function readFileSync() {
  throw new Error('readFileSync is not available in the browser');
}

export function writeFileSync() {
  throw new Error('writeFileSync is not available in the browser');
}

export function mkdirSync() {
  throw new Error('mkdirSync is not available in the browser');
}

export function statSync() {
  throw new Error('statSync is not available in the browser');
}
