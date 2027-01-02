export const INVALID_PARAMS = -32602;

import { COMPLEXITIES, TASK_TYPES, deriveStatus } from './model.mjs';
import { resolveConfig } from './config.mjs';
import { collectPools } from './probes/index.mjs';
import { plan, RouterError } from './router.mjs';
import { redact, redactDeep } from './redact.mjs';
import { disclose, disclosePools } from './disclose.mjs';

export class McpParamError extends Error {
  constructor(message) {
    super(message);
    this.name = 'McpParamError';
    this.code = INVALID_PARAMS;
  }
}

export const MCP_TOOLS = Object.freeze([
  {
    name: 'pgs_budget',
    annotations: { title: 'Check pool budgets', readOnlyHint: true, openWorldHint: true },
    description:
      'Read-only. Report the current budget/quota status of every configured AI pool. Never runs task CLIs.',
    inputSchema: {
      type: 'object',
      properties: { demo: { type: 'boolean', description: 'Use built-in sample data' } },
      additionalProperties: false,
    },
  },
  {
    name: 'pgs_plan',
    annotations: { title: 'Recommend a pool', readOnlyHint: true, openWorldHint: true },
    description:
      'Read-only. Recommend which pool should handle a task, with fallback order and warnings. Returns a suggested command but never executes it.',
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: { type: 'string', minLength: 1 },
        type: { type: 'string', enum: [...TASK_TYPES] },
        complexity: { type: 'string', enum: [...COMPLEXITIES] },
        allow_payg: { type: 'boolean', description: 'Let pay-as-you-go pools be selected. This spends money: only when the user asks for it' },
        allow_reserve: { type: 'boolean' },
        demo: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'pgs_pools',
    annotations: { title: 'List configured pools', readOnlyHint: true, openWorldHint: true },
    description:
      'Read-only. List the known pools and how each one is configured and probed. Never runs task CLIs.',
    inputSchema: {
      type: 'object',
      properties: { demo: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
]);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Strict validation driven by the tool's inputSchema. Error messages only ever
// mention schema-defined names and allowed values, never caller-supplied input.
function validateArgs(schema, rawArgs) {
  const args = rawArgs === undefined ? {} : rawArgs;
  if (!isPlainObject(args)) throw new McpParamError('Arguments must be a JSON object');
  const props = schema.properties;
  const allowed = Object.keys(props);
  for (const key of Reflect.ownKeys(args)) {
    if (typeof key !== 'string' || !Object.hasOwn(props, key)) {
      throw new McpParamError(`Unknown argument supplied; allowed: ${allowed.join(', ')}`);
    }
  }
  const out = {};
  for (const key of allowed) {
    const rule = props[key];
    const value = Object.hasOwn(args, key) ? args[key] : undefined;
    if (value === undefined) {
      if ((schema.required ?? []).includes(key)) {
        throw new McpParamError(`Missing required argument: ${key}`);
      }
      continue;
    }
    if (typeof value !== rule.type) {
      throw new McpParamError(`Argument "${key}" must be a ${rule.type}`);
    }
    if (rule.minLength !== undefined && value.trim().length < rule.minLength) {
      throw new McpParamError(`Argument "${key}" must not be empty`);
    }
    if (rule.enum && !rule.enum.includes(value)) {
      throw new McpParamError(`Argument "${key}" must be one of: ${rule.enum.join(', ')}`);
    }
    out[key] = value;
  }
  return out;
}

// Each run of %XX is decoded on its own: one that is not UTF-8 must not keep the others encoded.
function decodeUrl(url) {
  return url.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%[0-7][0-9a-f]/gi, decodeURIComponent);
    }
  });
}

// The parser percent-encodes some characters. A secret with one of them is only recognised in the decoded form.
export function publicUrl(url, redactOpts) {
  if (typeof url !== 'string') return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const shown = redact(`${parsed.origin}${parsed.pathname}`, redactOpts);
    const decoded = decodeUrl(shown);
    const masked = redact(decoded, redactOpts);
    return masked === decoded ? shown : masked;
  } catch {
    return null; // unparseable URLs may still carry credentials; drop them
  }
}

function toDate(now) {
  const value = typeof now === 'function' ? now() : now;
  if (value === undefined || value === null) return new Date();
  return value instanceof Date ? value : new Date(value);
}

// Redaction is always applied to the payload BEFORE it is serialised.
function textResult(payload, redactOpts) {
  const safe = redactDeep(payload, redactOpts);
  return { content: [{ type: 'text', text: JSON.stringify(safe) }] };
}

const READING_TTL_MS = 30_000;

async function readOnce(options, now) {
  const checkedAt = now.getTime();
  const pools = await collectPools(options);
  return { pools, checkedAt };
}

// Each server owns two slots, one for real data and one for demo data.
// Share only the reading. Routing, redaction and status still run per call.
export function createPoolReader() {
  const saved = new Map();
  const pending = new Map();
  return async (options, now) => {
    const key = options.demo;
    if (pending.has(key)) return pending.get(key);
    const previous = saved.get(key);
    if (previous) {
      const age = now.getTime() - previous.checkedAt;
      if (age >= 0 && age < READING_TTL_MS) return previous;
      saved.delete(key);
    }

    const reading = readOnce(options, now);
    pending.set(key, reading);
    try {
      const result = await reading;
      // Skipped providers have no reading to retry.
      if (result.pools.every(p => p.probe?.ok || p.probe?.skipped)) saved.set(key, result);
      return result;
    } finally {
      pending.delete(key);
    }
  };
}

// Read-only dispatcher: only ever calls collectPools() and plan(); it never
// spawns or executes external task CLIs.
export async function callMcpTool(name, rawArgs, { config, deps, now, defaultDemo = false, redactOpts, read = readOnce } = {}) {
  const tool = MCP_TOOLS.find((t) => t.name === name);
  if (!tool) throw new McpParamError('Unknown tool');

  const args = validateArgs(tool.inputSchema, rawArgs);
  // Server-enforced --demo wins: a caller passing demo:false cannot bypass it.
  const demo = defaultDemo === true ? true : (args.demo ?? Boolean(defaultDemo));
  const cfg = config ?? (await resolveConfig());
  const nowDate = toDate(now);
  const { pools, checkedAt } = await read({ config: cfg, demo, deps }, nowDate);

  if (name === 'pgs_budget') {
    // Status is derived from the raw pool; only the disclosed view (commandName
    // instead of the raw command template) is ever returned to the caller.
    const disclosed = disclosePools(pools);
    return textResult({
      checkedAt: new Date(checkedAt).toISOString(),
      demo,
      pools: disclosed.map((p, i) => ({
        ...p,
        ...(typeof p.url === 'string' ? { url: publicUrl(p.url, redactOpts) } : {}),
        status: deriveStatus(pools[i], { thresholds: cfg.thresholds, now: nowDate }),
      })),
    }, redactOpts);
  }

  if (name === 'pgs_pools') {
    return textResult({
      demo,
      pools: pools.map((p) => ({
        id: p.id,
        label: p.label,
        provider: p.provider,
        kind: p.kind,
        source: p.source,
        configured: p.probe?.ok === true,
        state: p.probe?.ok ? (p.state ?? 'available') : (p.probe?.skipped ?? 'error'),
        skipped: p.probe?.skipped ?? null,
        error: p.probe?.error ?? null,
        note: p.note ?? null,
        ...(p.offPlan ? { offPlan: p.offPlan } : {}),
      })),
    }, redactOpts);
  }

  // pgs_plan
  const { task, type, complexity, allow_payg, allow_reserve } = args;
  let d;
  try {
    d = plan({ task, type, complexity, allowPayg: allow_payg, allowReserve: allow_reserve, pools, config: cfg, now: nowDate });
  } catch (err) {
    if (!(err instanceof RouterError)) throw err;
    if (err.code === 'NO_POOL') {
      return { isError: true, content: [{ type: 'text', text: redact(err.message, redactOpts) }] };
    }
    throw new McpParamError(redact(err.message, redactOpts));
  }
  if (!d.chosen) {
    return { isError: true, content: [{ type: 'text', text: redact([...d.reasons, d.recommendation].join(' — '), redactOpts) }] };
  }
  const chosenPool = pools.find((p) => p.id === d.chosen.poolId);
  // Never expose the expanded task or configured command arguments.
  const view = disclose(d);
  return textResult({
    recommended: d.chosen.poolId,
    pool: d.chosen.poolId,
    label: d.chosen.label,
    provider: chosenPool?.provider ?? null,
    status: d.chosen.status,
    reason: d.reasons[0] ?? '',
    reasons: d.reasons,
    commandName: view.commandName,
    taskLength: view.taskLength,
    fallbackOrder: d.fallbackChain.map((a) => ({
      pool: a.poolId,
      label: a.label,
      status: a.status,
      reason: a.why,
    })),
    warnings: d.warnings,
  }, redactOpts);
}
