export const INVALID_PARAMS = -32602;

import { COMPLEXITIES, TASK_TYPES, deriveStatus } from './model.mjs';
import { resolveConfig } from './config.mjs';
import { collectPools } from './probes/index.mjs';
import { plan, RouterError } from './router.mjs';
import { redact, redactDeep } from './redact.mjs';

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
    description:
      'Read-only. Recommend which pool should handle a task, with fallback order and warnings. Returns a suggested command but never executes it.',
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: { type: 'string', minLength: 1 },
        type: { type: 'string', enum: [...TASK_TYPES] },
        complexity: { type: 'string', enum: [...COMPLEXITIES] },
        allow_reserve: { type: 'boolean' },
        demo: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'pgs_pools',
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

function toDate(now) {
  const value = typeof now === 'function' ? now() : now;
  if (value === undefined || value === null) return new Date();
  return value instanceof Date ? value : new Date(value);
}

function textResult(payload, redactOpts) {
  return { content: [{ type: 'text', text: JSON.stringify(redactDeep(payload, redactOpts)) }] };
}

// Read-only dispatcher: only ever calls collectPools() and plan(); it never
// spawns or executes external task CLIs.
export async function callMcpTool(name, rawArgs, { config, deps, now, defaultDemo = false, redactOpts } = {}) {
  const tool = MCP_TOOLS.find((t) => t.name === name);
  if (!tool) throw new McpParamError('Unknown tool');

  const args = validateArgs(tool.inputSchema, rawArgs);
  const demo = args.demo ?? Boolean(defaultDemo);
  const cfg = config ?? (await resolveConfig());
  const nowDate = toDate(now);
  const pools = await collectPools({ config: cfg, demo, deps });

  if (name === 'pgs_budget') {
    return textResult({
      checkedAt: nowDate.toISOString(),
      demo,
      pools: pools.map((p) => ({
        ...p,
        status: deriveStatus(p, { thresholds: cfg.thresholds, now: nowDate }),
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
      })),
    }, redactOpts);
  }

  // pgs_plan
  const { task, type, complexity, allow_reserve } = args;
  let d;
  try {
    d = plan({ task, type, complexity, allowReserve: allow_reserve, pools, config: cfg, now: nowDate });
  } catch (err) {
    if (!(err instanceof RouterError)) throw err;
    if (err.code === 'NO_POOL') {
      return { isError: true, content: [{ type: 'text', text: redact(err.message, redactOpts) }] };
    }
    throw new McpParamError(redact(err.message, redactOpts));
  }
  if (!d.chosen) {
    return { isError: true, content: [{ type: 'text', text: redact(d.reasons.join(' — ') || 'no eligible pool', redactOpts) }] };
  }
  const chosenPool = pools.find((p) => p.id === d.chosen.poolId);
  return textResult({
    recommended: d.chosen.poolId,
    pool: d.chosen.poolId,
    label: d.chosen.label,
    provider: chosenPool?.provider ?? null,
    status: d.chosen.status,
    reason: d.reasons[0] ?? '',
    reasons: d.reasons,
    command: d.command ?? null,
    fallbackOrder: d.fallbackChain.map((a) => ({
      pool: a.poolId,
      label: a.label,
      status: a.status,
      reason: a.why,
    })),
    warnings: d.warnings,
  }, redactOpts);
}
