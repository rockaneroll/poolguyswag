
// Browser stand-in for node:child_process: the core modules import these names at load time but never call them on the paths the site uses.

export function spawn() {
  throw new Error('spawn is not available in the browser');
}

export function execFile() {
  throw new Error('execFile is not available in the browser');
}
