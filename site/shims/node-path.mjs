
// Browser stand-in for node:path: small POSIX string versions, because the core modules may call basename/join on plain strings.

export const sep = '/';
export const delimiter = ':';

/** @param {string} path @returns {string} the path without trailing slashes */
function stripTrailingSlashes(path) {
  return path.replace(/\/+$/, '');
}

/**
 * Collapse ".", ".." and repeated slashes.
 * @param {string} path
 * @returns {string}
 */
export function normalize(path) {
  if (path === '') return '.';
  const absolute = path.startsWith('/');
  const trailing = path.endsWith('/');
  const out = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') out.push(segment);
    else if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
    else if (!absolute) out.push('..');
  }
  let result = out.join('/');
  if (result === '' && !absolute) result = '.';
  if (trailing && result !== '') result += '/';
  return absolute ? `/${result}` : result;
}

/** @param {string} path @returns {boolean} */
export function isAbsolute(path) {
  return path.startsWith('/');
}

/** @param {...string} parts @returns {string} */
export function join(...parts) {
  const joined = parts.filter((part) => part !== '').join('/');
  return joined === '' ? '.' : normalize(joined);
}

/**
 * Resolve right to left until an absolute path is formed. The browser has no
 * working directory, so "/" stands in for it.
 * @param {...string} parts
 * @returns {string}
 */
export function resolve(...parts) {
  let path = '';
  for (let i = parts.length - 1; i >= 0 && !path.startsWith('/'); i -= 1) {
    if (parts[i] !== '') path = path === '' ? parts[i] : `${parts[i]}/${path}`;
  }
  if (!path.startsWith('/')) path = `/${path}`;
  const out = normalize(path);
  return out.length > 1 && out.endsWith('/') ? out.slice(0, -1) : out;
}

/** @param {string} path @param {string} [suffix] @returns {string} */
export function basename(path, suffix = '') {
  const trimmed = stripTrailingSlashes(path);
  const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  if (suffix !== '' && base !== suffix && base.endsWith(suffix)) return base.slice(0, -suffix.length);
  return base;
}

/** @param {string} path @returns {string} */
export function dirname(path) {
  const trimmed = stripTrailingSlashes(path);
  const index = trimmed.lastIndexOf('/');
  if (index === -1) return path.startsWith('/') ? '/' : '.';
  if (index === 0) return '/';
  return stripTrailingSlashes(trimmed.slice(0, index)) || '/';
}

/** @param {string} path @returns {string} the extension including its dot, or '' */
export function extname(path) {
  const base = basename(path);
  if (base === '..') return '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot);
}

/** @param {string} from @param {string} to @returns {string} */
export function relative(from, to) {
  const a = resolve(from).split('/').filter(Boolean);
  const b = resolve(to).split('/').filter(Boolean);
  let shared = 0;
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared += 1;
  return [...a.slice(shared).map(() => '..'), ...b.slice(shared)].join('/');
}
