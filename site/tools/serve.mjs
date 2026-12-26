
// Zero-dependency dev server for the landing page. It serves site/ and maps
// /core/* -> src/* and /assets/* -> docs/assets/*, the same layout the Pages build assembles.
//
// Usage: node site/tools/serve.mjs [--port 4173]
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_PORT = 4173;
const DEFAULT_HOST = '127.0.0.1';
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** URL prefix -> directory. First match wins, so "/" stays last. */
const MOUNTS = [
  ['/core/', resolve(REPO_ROOT, 'src')],
  ['/assets/', resolve(REPO_ROOT, 'docs', 'assets')],
  ['/', resolve(REPO_ROOT, 'site')],
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

/** True when `file` is `root` itself or lies below it (path comparison only, no disk access). */
function isInside(root, file) {
  const inside = relative(root, file);
  return !(inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside));
}

/**
 * Map a raw request URL to a file on disk and the mount root it must stay in.
 * @param {string} rawUrl request target as received, e.g. "/core/router.mjs?x=1"
 * @returns {{ file: string, root: string } | { status: number, message: string }}
 */
function resolveTarget(rawUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(rawUrl.split(/[?#]/)[0]);
  } catch {
    return { status: 400, message: 'Bad Request' };
  }
  if (!pathname.startsWith('/') || pathname.includes('\0')) return { status: 400, message: 'Bad Request' };
  if (pathname === '/') pathname = '/index.html';

  const [prefix, root] = MOUNTS.find(([mount]) => pathname.startsWith(mount));
  const file = resolve(root, `./${pathname.slice(prefix.length)}`);
  if (!isInside(root, file)) return { status: 403, message: 'Forbidden' };
  return { file, root };
}

/**
 * Map a raw request URL to a file on disk.
 * @param {string} rawUrl request target as received, e.g. "/core/router.mjs?x=1"
 * @returns {{ file: string } | { status: number, message: string }}
 */
export function locate(rawUrl) {
  const target = resolveTarget(rawUrl);
  return 'file' in target ? { file: target.file } : target;
}

/** Send a short plain-text response (no body for HEAD). */
function sendText(req, res, status, message, extraHeaders = {}) {
  const body = `${message}\n`;
  res.writeHead(status, {
    ...BASE_HEADERS,
    ...extraHeaders,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function handle(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(req, res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }
  const target = resolveTarget(req.url ?? '/');
  if (!target.file) {
    sendText(req, res, target.status, target.message);
    return;
  }
  // The lexical check above cannot see symlinks: a link inside a mount may
  // point anywhere on disk. Compare the real paths before serving anything.
  let realFile;
  let realRoot;
  try {
    [realFile, realRoot] = await Promise.all([realpath(target.file), realpath(target.root)]);
  } catch {
    sendText(req, res, 404, 'Not Found');
    return;
  }
  if (!isInside(realRoot, realFile)) {
    sendText(req, res, 403, 'Forbidden');
    return;
  }
  let info;
  try {
    info = await stat(realFile);
  } catch {
    info = null;
  }
  if (!info || !info.isFile()) {
    sendText(req, res, 404, 'Not Found');
    return;
  }
  const type = MIME[extname(target.file).toLowerCase()] ?? 'application/octet-stream';
  if (req.method === 'HEAD') {
    res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': info.size });
    res.end();
    return;
  }
  const body = await readFile(realFile);
  res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': body.length });
  res.end(body);
}

/**
 * Start the dev server. The returned server is already asked to listen; wait
 * for its "listening" event before reading server.address().
 * @param {{ port?: number, host?: string }} [options] port 0 picks a free port
 * @returns {import('node:http').Server}
 */
export function startServer({ port = DEFAULT_PORT, host = DEFAULT_HOST } = {}) {
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else sendText(req, res, 500, 'Internal Server Error');
    });
  });
  server.listen(port, host);
  return server;
}

/** @param {string[]} argv @returns {number} the port from "--port N", or the default */
function parsePort(argv) {
  const index = argv.indexOf('--port');
  if (index === -1) return DEFAULT_PORT;
  const value = argv[index + 1] ?? '';
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) throw new Error('--port expects a number between 0 and 65535');
  return port;
}

function main() {
  let port;
  try {
    port = parsePort(process.argv.slice(2));
  } catch (error) {
    console.error(`pgs site: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  const server = startServer({ port });
  server.on('error', (error) => {
    console.error(`pgs site: cannot listen on port ${port} (${error.code ?? 'error'})`);
    process.exitCode = 1;
  });
  server.on('listening', () => {
    console.log(`pgs site: http://${DEFAULT_HOST}:${server.address().port}/`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
