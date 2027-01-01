import { toAcp } from './acp.mjs';
import {
  INTERNAL_ERROR, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND,
  isPlainObject, rpcError, rpcHandler, rpcResult, runStdio,
} from './mcp.mjs';
import { createPoolReader, publicUrl } from './mcp-tools.mjs';
import { redactDeep, secretsFromEnv } from './redact.mjs';
import { NAME, VERSION } from './version.mjs';

// Only the connection-level quota methods from the draft. No session or task dispatch.
export function runAcpServer(options) {
  const { config, deps, defaultDemo, env, home, now } = options;
  const redactOpts = { secrets: secretsFromEnv(env), home };
  const read = createPoolReader();
  let initialized = false;

  const handle = rpcHandler(async ({ method, params }, id) => {
    if (method === 'initialize') {
      if (initialized) return rpcError(id, INVALID_REQUEST, 'already initialized');
      if (!isPlainObject(params) || !Number.isSafeInteger(params.protocolVersion) || params.protocolVersion < 1) {
        return rpcError(id, INVALID_PARAMS, 'initialize needs a positive integer protocolVersion');
      }
      if (['clientCapabilities', 'clientInfo', '_meta'].some(k => params[k] !== undefined && !isPlainObject(params[k]))) {
        return rpcError(id, INVALID_PARAMS, 'invalid initialization parameters');
      }
      initialized = true;
      return rpcResult(id, {
        protocolVersion: 1, agentCapabilities: { quota: {} }, authMethods: [],
        agentInfo: { name: NAME, version: VERSION },
      });
    }
    if (method !== 'quota/status') return rpcError(id, METHOD_NOT_FOUND, 'method not found');
    if (!initialized) return rpcError(id, INVALID_REQUEST, 'initialize before quota/status');
    if (params !== undefined && (!isPlainObject(params) || Object.keys(params).some(k => k !== '_meta')
        || (params._meta !== undefined && !isPlainObject(params._meta)))) {
      return rpcError(id, INVALID_PARAMS, 'quota/status accepts only optional _meta');
    }

    try {
      const time = now();
      const { pools } = await read({ config, demo: defaultDemo, deps }, time);
      const snapshot = toAcp(pools.map(p => ({ ...p, url: publicUrl(p.url, redactOpts) })), { config, now: time });
      return rpcResult(id, redactDeep(snapshot, redactOpts));
    } catch {
      return rpcError(id, INTERNAL_ERROR, 'could not read quota');
    }
  });
  return runStdio(handle, options);
}
