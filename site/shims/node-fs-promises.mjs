
// Browser stand-in for node:fs/promises: the core modules import these names at load time but never call them on the paths the site uses.

export const constants = Object.freeze({});

/** Rejects, like the real call would for a missing file. */
export async function access() {
  throw new Error('access is not available in the browser');
}

export async function stat() {
  throw new Error('stat is not available in the browser');
}

export async function readFile() {
  throw new Error('readFile is not available in the browser');
}

export async function writeFile() {
  throw new Error('writeFile is not available in the browser');
}

export async function mkdir() {
  throw new Error('mkdir is not available in the browser');
}
