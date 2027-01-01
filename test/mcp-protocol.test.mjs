import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMcpHandler, INVALID_PARAMS, INVALID_REQUEST, MCP_INSTRUCTIONS } from '../src/mcp.mjs';
import { VERSION } from '../src/version.mjs';
import { sealedDeps } from './helpers.mjs';

for (const [requested, expected] of [
  ['2024-11-05', '2024-11-05'],
  ['2025-06-18', '2025-06-18'],
  ['2025-11-25', '2025-11-25'],
  ['2025-03-26', '2024-11-05'], // Older clients cannot use the newer revisions.
  ['2099-01-01', '2025-11-25'],
]) {
  test(`initialize negotiates ${expected} for ${requested}`, async () => {
    const handle = createMcpHandler({ deps: sealedDeps(), defaultDemo: true });
    let id = 0;
    const send = (method, params) => handle({ jsonrpc: '2.0', id: ++id, method, params });
    const init = { protocolVersion: requested, capabilities: {}, clientInfo: { name: 'test', version: '1' } };
    const ready = await send('initialize', init);
    assert.deepEqual(ready.result, {
      protocolVersion: expected,
      capabilities: { tools: {} },
      serverInfo: { name: 'poolguyswag', version: VERSION },
      instructions: MCP_INSTRUCTIONS,
    });
    assert.match(MCP_INSTRUCTIONS, /call the pgs_budget tool once/);
    assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.deepEqual((await send('tools/list')).result.tools.map(t => t.name), ['pgs_budget', 'pgs_plan', 'pgs_pools']);

    const again = await send('initialize', { ...init, protocolVersion: '2024-11-05' });
    assert.equal(again.error.code, INVALID_REQUEST);
    const unknown = await send('tools/call', { name: 'missing' });
    assert.equal(unknown.error.code, INVALID_PARAMS);
    const malformed = await send('tools/call', { name: 'pgs_plan', arguments: [] });
    assert.equal(malformed.error.code, INVALID_PARAMS);
    const invalid = await send('tools/call', { name: 'pgs_plan', arguments: {} });
    if (expected === '2025-11-25') {
      assert.equal(invalid.result.isError, true);
      assert.match(invalid.result.content[0].text, /Missing required argument: task/);
    } else {
      assert.equal(invalid.error.code, INVALID_PARAMS);
    }
  });
}
