import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { runMcpServer } from '../src/mcp.mjs';
import { NOW, sealedDeps } from './helpers.mjs';

const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const INIT = { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } };

test('a synchronous write callback with write() returning false still waits for drain', async () => {
  const stdout = new EventEmitter();
  let writes = 0;
  stdout.write = (chunk, cb) => { writes += 1; if (typeof cb === 'function') cb(); return false; };
  let resolved = false;
  let drainedBeforeResolve = false;
  setTimeout(() => { drainedBeforeResolve = !resolved; stdout.emit('drain'); }, 40);
  const stdin = new PassThrough();
  const p = runMcpServer({ stdin, stdout, now: () => NOW, deps: sealedDeps() }).then(() => { resolved = true; });
  stdin.end(rpc(1, 'ping') + '\n');
  await p;
  assert.equal(drainedBeforeResolve, true);
  assert.ok(writes >= 1);
});
