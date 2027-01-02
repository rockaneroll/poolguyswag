import { VERSION } from './version.mjs';
import { sanitizeError, secretsFromEnv } from './redact.mjs';
import { INVALID_PARAMS, MCP_TOOLS, McpParamError, callMcpTool, createPoolReader } from './mcp-tools.mjs';

export { INVALID_PARAMS };

// Oldest first. 2025-03-26 requires receivers to accept JSON-RPC batches.
const SUPPORTED_VERSIONS = ['2024-11-05', '2025-06-18', '2025-11-25'];
export const MCP_PROTOCOL_VERSION = SUPPORTED_VERSIONS.at(-1);
/** Sent with `initialize`. Without it agents have the tools but rarely think of asking before they hand out work. */
export const MCP_INSTRUCTIONS = 'Before you choose which coding agent (claude, codex or another CLI) gets a large, long or unattended task, '
  + 'call the pgs_budget tool once and use what it says. Skip it for small tasks and plain questions.';
export const MAX_MESSAGE_BYTES = 64 * 1024;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INTERNAL_ERROR = -32603;

function negotiateVersion(requested) {
  // March clients can use the older revision but may reject anything newer.
  if (requested === '2025-03-26') return '2024-11-05';
  return SUPPORTED_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION;
}

export const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const isValidId = (id) => typeof id === 'string' || Number.isSafeInteger(id);
export const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result: result === undefined ? {} : result });
export const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const makeRedactOpts = (env, home) => ({ secrets: secretsFromEnv(env), home });

function safeMessage(err, redactOpts) {
  try {
    const s = sanitizeError(err, redactOpts);
    const text = typeof s === 'string' ? s : s?.message;
    return typeof text === 'string' && text ? text : 'internal error';
  } catch {
    return 'internal error';
  }
}

export function rpcHandler(dispatch) {
  return async function handleMessage(msg) {
    if (!isPlainObject(msg)) {
      return rpcError(null, INVALID_REQUEST, 'invalid request: expected a JSON-RPC 2.0 object');
    }
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
    if (hasId && !isValidId(msg.id)) {
      return rpcError(null, INVALID_REQUEST, 'invalid request: id must be a string or a safe integer');
    }
    const id = hasId ? msg.id : null;
    if (msg.jsonrpc !== '2.0') return rpcError(id, INVALID_REQUEST, 'invalid request: jsonrpc must be "2.0"');
    if (typeof msg.method !== 'string') return rpcError(id, INVALID_REQUEST, 'invalid request: method must be a string');
    // JSON-RPC notifications never get a response (and are not executed: nothing here is fire-and-forget).
    if (!hasId) return null;
    return dispatch(msg, id);
  };
}

export function createMcpHandler({ config, deps, env = process.env, home, now = () => new Date(), defaultDemo = false } = {}) {
  const redactOpts = makeRedactOpts(env, home);
  const ctx = { config, deps, env, home, now, defaultDemo, redactOpts, read: createPoolReader() };
  let protocolVersion = null;

  return rpcHandler(async (msg, id) => {
    try {
      switch (msg.method) {
        case 'initialize':
          if (protocolVersion) return rpcError(id, INVALID_REQUEST, 'already initialized');
          {
            const p = msg.params;
            const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
            const ok = isPlainObject(p) && nonEmpty(p.protocolVersion) && isPlainObject(p.capabilities)
              && isPlainObject(p.clientInfo) && nonEmpty(p.clientInfo.name) && nonEmpty(p.clientInfo.version);
            if (!ok) {
              return rpcError(id, INVALID_PARAMS, 'invalid params: initialize needs protocolVersion (string), capabilities (object) and clientInfo { name, version }');
            }
          }
          protocolVersion = negotiateVersion(msg.params.protocolVersion);
          return rpcResult(id, {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'poolguyswag', version: VERSION },
            instructions: MCP_INSTRUCTIONS,
          });
        case 'notifications/initialized':
          return rpcError(id, INVALID_REQUEST, 'notifications/initialized must be a notification');
        case 'ping':
          if (msg.params !== undefined && !isPlainObject(msg.params)) return rpcError(id, INVALID_PARAMS, 'invalid params: params must be an object');
          return rpcResult(id, {});
        case 'tools/list':
          if (!protocolVersion) return rpcError(id, INVALID_REQUEST, 'server not initialized');
          if (msg.params !== undefined && !isPlainObject(msg.params)) return rpcError(id, INVALID_PARAMS, 'invalid params: params must be an object');
          return rpcResult(id, { tools: MCP_TOOLS });
        case 'tools/call': {
          if (!protocolVersion) return rpcError(id, INVALID_REQUEST, 'server not initialized');
          const params = msg.params;
          if (!isPlainObject(params)) return rpcError(id, INVALID_PARAMS, 'invalid params: params must be an object');
          if (typeof params.name !== 'string' || params.name.length === 0) {
            return rpcError(id, INVALID_PARAMS, 'invalid params: name must be a non-empty string');
          }
          if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
            return rpcError(id, INVALID_PARAMS, 'invalid params: arguments must be an object');
          }
          return rpcResult(id, await callMcpTool(params.name, params.arguments ?? {}, ctx));
        }
        default:
          return rpcError(id, METHOD_NOT_FOUND, 'method not found');
      }
    } catch (err) {
      const message = safeMessage(err, redactOpts);
      // In 2025-11-25 a known tool reports input validation failures in its result.
      if (protocolVersion === '2025-11-25' && err instanceof McpParamError
          && MCP_TOOLS.some(tool => tool.name === msg.params?.name)) {
        return rpcResult(id, { isError: true, content: [{ type: 'text', text: message }] });
      }
      const code = err instanceof McpParamError ? INVALID_PARAMS : INTERNAL_ERROR;
      return rpcError(id, code, message);
    }
  });
}

// Reads stdin chunk by chunk and waits for each chunk to be fully handled
// (responses written, stdout drained) before pulling the next one, so a slow
// consumer of stdout stops stdin from being read ahead.
// control.stop() ends the read early (used when stdout fails while idle).
async function readChunks(stream, onChunk, control = {}) {
  const queue = [];
  let wake = null;
  let done = false;
  let failure = null;
  const kick = () => { const w = wake; wake = null; w?.(); };
  const onData = (chunk) => { queue.push(chunk); stream.pause?.(); kick(); };
  const onEnd = () => { done = true; kick(); };
  const onError = (err) => { failure = err; kick(); };
  control.stop = () => {
    stream.pause?.();
    stream.off?.('data', onData);
    stream.off?.('end', onEnd);
    stream.off?.('close', onEnd);
    stream.off?.('error', onError);
    queue.length = 0;
    done = true;
    kick();
  };
  stream.on('data', onData);
  stream.once('end', onEnd);
  stream.once('close', onEnd);
  stream.once('error', onError);
  try {
    for (;;) {
      while (queue.length > 0) await onChunk(queue.shift());
      if (failure) throw failure;
      if (done || stream.readableEnded || stream.destroyed) return;
      const waiting = new Promise((resolve) => { wake = resolve; });
      stream.resume?.();
      await waiting;
    }
  } finally {
    stream.off?.('data', onData);
    stream.off?.('end', onEnd);
    stream.off?.('close', onEnd);
    stream.off?.('error', onError);
  }
}

export function runMcpServer(options = {}) {
  return runStdio(createMcpHandler(options), options);
}

export async function runStdio(handleMessage, {
  stdin = process.stdin, stdout = process.stdout, env = process.env, home, maxMessageBytes = MAX_MESSAGE_BYTES,
} = {}) {
  const redactOpts = makeRedactOpts(env, home);
  let writeError = null;
  let busy = false; // true while a chunk (or the final line) is being handled
  let failIdle;
  let endIdle;
  let outClosed = false;
  const idleFailure = new Promise((resolve, reject) => { endIdle = resolve; failIdle = reject; });
  const reader = {};
  // While busy, send() notices the failure as before. While idle (waiting for
  // stdin) nothing would, so reject right away and stop reading stdin.
  const onOutError = (err) => {
    writeError = err;
    if (busy) return;
    failIdle(err);
    reader.stop?.();
  };
  stdout.on?.('error', onOutError);
  // stdout can also close without an error; while idle nothing would notice,
  // so resolve cleanly and stop reading stdin.
  const onOutClose = () => {
    outClosed = true;
    if (busy) return;
    if (writeError) failIdle(writeError); else endIdle();
    reader.stop?.();
  };
  stdout.once?.('close', onOutClose);
  const send = async (res) => {
    if (res === null || res === undefined) return;
    if (writeError) throw writeError;
    const safe = Object.hasOwn(res, 'result')
      ? { jsonrpc: '2.0', id: res.id, result: res.result }
      : { jsonrpc: '2.0', id: res.id, error: { code: res.error.code, message: safeMessage(res.error.message, redactOpts) } };
    // One error listener and one close listener stay attached from before the
    // write until the write callback AND (when the buffer is full) drain have
    // completed, so no close can slip through a gap between waits.
    await new Promise((resolve, reject) => {
      let settled = false;
      let cbDone = false;
      let drained = false;
      let needsDrain = false;
      let writeReturned = false;
      const maybeResolve = () => {
        if (!writeReturned || !cbDone) return;
        if (needsDrain && !drained) return;
        settle();
      };
      const cleanup = () => {
        stdout.off?.('error', onFail);
        stdout.off?.('close', onClose);
        stdout.off?.('drain', onDrain);
      };
      const settle = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err); else resolve();
      };
      const onFail = (err) => settle(err);
      const onClose = () => settle(new Error('stdout closed before write completed'));
      const onDrain = () => { drained = true; maybeResolve(); };
      stdout.once?.('error', onFail);
      stdout.once?.('close', onClose);
      stdout.on?.('drain', onDrain);
      try {
        const ok = stdout.write(JSON.stringify(safe) + '\n', (err) => {
          if (err) return settle(err);
          cbDone = true;
          maybeResolve();
        });
        needsDrain = ok === false;
        writeReturned = true;
        maybeResolve();
      } catch (err) {
        settle(err);
      }
    });
  };
  // Lines are handled one at a time, and each response is awaited (including
  // stdout drain) before the next line or chunk is read.
  // (line handling is inline in endLine so stdout failures propagate)

  let chunks = [];
  let byteLen = 0;
  let oversized = false;

  const endLine = async () => {
    const tooBig = oversized;
    const text = tooBig ? '' : Buffer.concat(chunks, byteLen).toString('utf8').trim();
    chunks = [];
    byteLen = 0;
    oversized = false;
    if (tooBig) {
      await send(rpcError(null, INVALID_REQUEST, `message exceeds max size of ${maxMessageBytes} bytes`));
      return;
    }
    if (!text) return;
    let res;
    try {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        res = rpcError(null, PARSE_ERROR, 'parse error: invalid JSON');
      }
      if (res === undefined) res = await handleMessage(msg);
    } catch (err) {
      // Only handler failures become an INTERNAL_ERROR response; stdout
      // failures below propagate out of runStdio without a second write.
      res = rpcError(null, INTERNAL_ERROR, safeMessage(err, redactOpts));
    }
    await send(res);
  };

  const feed = async (chunk) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < buf.length) {
      const nl = buf.indexOf(0x0a, start);
      const end = nl === -1 ? buf.length : nl;
      if (!oversized) {
        const slice = buf.subarray(start, end);
        if (byteLen + slice.length > maxMessageBytes) {
          oversized = true; // drop what we have and skip bytes until the next newline
          chunks = [];
          byteLen = 0;
        } else if (slice.length > 0) {
          chunks.push(slice);
          byteLen += slice.length;
        }
      }
      if (nl === -1) break;
      await endLine();
      start = nl + 1;
    }
  };

  try {
    const reading = readChunks(stdin, async (chunk) => {
      busy = true;
      try { await feed(chunk); } finally {
        busy = false;
        if (outClosed && !writeError) reader.stop?.();
      }
      if (outClosed && writeError) throw writeError;
    }, reader);
    // Promise.race keeps both promises handled, so a late rejection of either is never unhandled.
    await Promise.race([reading, idleFailure]);
    if (outClosed) {
      if (writeError) throw writeError; // a close after an error still rejects
      return; // stdout closed cleanly: nothing left to write
    }
    busy = true;
    if (byteLen > 0 || oversized) await endLine(); // final line without a trailing newline
  } finally {
    stdout.off?.('error', onOutError);
    stdout.off?.('close', onOutClose);
  }
}
