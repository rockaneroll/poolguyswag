
// Keeps the CSP in site/index.html in step with its inline importmap: the
// script-src directive must carry the sha256 of the importmap's exact text.
//
// Usage: node site/tools/csp-hash.mjs          print the hash, exit 1 if the CSP is stale
//        node site/tools/csp-hash.mjs --write  update the CSP meta in place
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const INDEX_URL = new URL('../index.html', import.meta.url);
const IMPORTMAP_RE = /<script\b[^>]*\btype\s*=\s*["']importmap["'][^>]*>([\s\S]*?)<\/script>/i;
const HASH_TOKEN_RE = /'sha256-[^']*'/;

/**
 * Find the CSP meta tag.
 * @param {string} html
 * @returns {{ tag: string, index: number, content: string } | null}
 */
function findCsp(html) {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(tag);
    if (content) return { tag, index: match.index, content: content[1] };
  }
  return null;
}

/** @param {string} directive @returns {boolean} */
function isScriptSrc(directive) {
  return /^\s*script-src(?:\s|$)/i.test(directive);
}

/**
 * sha256 of the inline importmap's text, base64 encoded (without the "sha256-" prefix).
 * Line endings are normalized to LF first, exactly as an HTML parser does.
 * @param {string} html
 * @returns {string}
 */
export function importmapHash(html) {
  const match = IMPORTMAP_RE.exec(html);
  if (!match) throw new Error('site/index.html: no inline <script type="importmap"> found');
  const text = match[1].replace(/\r\n?/g, '\n');
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

/**
 * The base64 sha256 values listed in the CSP meta's script-src directive.
 * @param {string} html
 * @returns {string[]}
 */
export function cspHashes(html) {
  const csp = findCsp(html);
  if (!csp) return [];
  const scriptSrc = csp.content.split(';').find(isScriptSrc) ?? '';
  return [...scriptSrc.matchAll(/'sha256-([^']*)'/g)].map((match) => match[1]);
}

/**
 * Return html with the importmap hash written into the CSP script-src: it
 * replaces 'sha256-<anything>' or the IMPORTMAP_HASH placeholder, or appends.
 * @param {string} html
 * @returns {string}
 */
export function updateCsp(html) {
  const csp = findCsp(html);
  if (!csp) throw new Error('site/index.html: no Content-Security-Policy meta found');
  const token = `'sha256-${importmapHash(html)}'`;
  const directives = csp.content.split(';');
  if (!directives.some(isScriptSrc)) throw new Error('site/index.html: the CSP has no script-src directive');
  const content = directives
    .map((directive) => {
      if (!isScriptSrc(directive)) return directive;
      if (HASH_TOKEN_RE.test(directive)) return directive.replace(HASH_TOKEN_RE, token);
      if (directive.includes('IMPORTMAP_HASH')) return directive.replace(/'?IMPORTMAP_HASH'?/, token);
      return `${directive.trimEnd()} ${token}`;
    })
    .join(';');
  const tag = csp.tag.replace(`"${csp.content}"`, () => `"${content}"`);
  return html.slice(0, csp.index) + tag + html.slice(csp.index + csp.tag.length);
}

/** @param {string[]} argv @returns {number} exit code */
function main(argv) {
  const html = readFileSync(INDEX_URL, 'utf8');
  const hash = importmapHash(html);
  if (argv.includes('--write')) {
    const next = updateCsp(html);
    if (next !== html) writeFileSync(INDEX_URL, next);
    console.log(`sha256-${hash}`);
    return 0;
  }
  console.log(`sha256-${hash}`);
  if (cspHashes(html).includes(hash)) return 0;
  console.error('site/index.html: the CSP script-src does not contain this hash. Run: node site/tools/csp-hash.mjs --write');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
