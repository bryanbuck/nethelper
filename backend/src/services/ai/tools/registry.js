/**
 * The AI tool registry (ROADMAP item 25): one set of read-only tools behind
 * every way a model reaches NetHelper. The MCP server (phase 1) lists and calls
 * them for the user's own LLM client; automation AI steps (phases 2-3) will
 * call them in process. The guardrails live here, once:
 *
 *   - Each tool declares a data class (constants/ai.js) and a minimum role.
 *     A caller sees only the tools its access allows (`visibleTools`), and
 *     calling any other is the same "no such tool" as a name that doesn't exist.
 *   - The caller's device scope (null = every device, { groupIds }) is resolved
 *     once per call into `ctx.scope`, and every tool filters its rows by it.
 *     A device outside the scope is "not found", never "forbidden".
 *   - Arguments are checked against the tool's schema (schema.js).
 *   - Every call is audited (`ai.tool-call`), refused ones included.
 *   - No tool writes, contacts a device or a cloud, or returns a credential.
 *
 * Tool definition:
 *   { name, title, description, dataClass, minRole, inputSchema, run(args, ctx) }
 * `run` returns a plain JSON-able object. Text in it that came from devices or
 * clouds (hostnames, port descriptions, LLDP, alarm text) is untrusted: the
 * transport must present results as data, never as instructions.
 */
const { getPrisma } = require('../../../config/database');
const audit = require('../../audit.service');
const logger = require('../../../utils/logger');
const { DATA_CLASSES, ROLE_RANK } = require('../../../constants/ai');
const { validateArgs, assertSchema } = require('./schema');

class ToolError extends Error {
  /**
   * @param {string} code  UNKNOWN_TOOL | INVALID_ARGUMENTS | NOT_FOUND | AMBIGUOUS | UNAVAILABLE
   */
  constructor(code, message) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

const TOOLS = new Map();

function defineTool(def) {
  const { name, description, dataClass, minRole, inputSchema, run } = def;
  if (!/^[a-z][a-z0-9_]{1,62}$/.test(name || '')) throw new Error(`Invalid tool name ${name}`);
  if (TOOLS.has(name)) throw new Error(`Tool ${name} is defined twice`);
  if (!description) throw new Error(`Tool ${name} needs a description`);
  if (!DATA_CLASSES.includes(dataClass)) throw new Error(`Tool ${name}: unknown data class ${dataClass}`);
  if (!(minRole in ROLE_RANK)) throw new Error(`Tool ${name}: unknown role ${minRole}`);
  if (typeof run !== 'function') throw new Error(`Tool ${name} needs run()`);
  assertSchema(name, inputSchema);
  const tool = Object.freeze({ ...def, title: def.title || name });
  TOOLS.set(name, tool);
  return tool;
}

/** Whether `access` ({ role, dataClasses }) may use the tool. */
function allows(tool, access) {
  return Boolean(access)
    && (access.dataClasses || []).includes(tool.dataClass)
    && (ROLE_RANK[access.role] ?? -1) >= ROLE_RANK[tool.minRole];
}

/** The tools `access` may use, as listed to a client. */
function visibleTools(access) {
  return [...TOOLS.values()].filter((t) => allows(t, access)).map(describe);
}

function describe(tool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    dataClass: tool.dataClass,
    inputSchema: tool.inputSchema,
  };
}

/**
 * The caller's device scope, resolved for one call.
 *   all        true when every device is in scope
 *   deviceIds  Set of ids in scope (null when all)
 *   where      Prisma where clause for Device rows
 *   whereVia(relation) the same clause on a row's device relation, e.g. 'device'
 *   has(id)    whether a device id is in scope (false for null)
 */
async function resolveScope(deviceScope) {
  const groupIds = deviceScope?.groupIds;
  if (!Array.isArray(groupIds)) {
    return { all: true, deviceIds: null, where: {}, whereVia: () => ({}), has: (id) => Boolean(id) };
  }
  const rows = groupIds.length
    ? await getPrisma().device.findMany({ where: { deviceGroups: { some: { id: { in: groupIds } } } }, select: { id: true } })
    : [];
  const deviceIds = new Set(rows.map((r) => r.id));
  const where = { id: { in: [...deviceIds] } };
  return {
    all: false,
    deviceIds,
    where,
    whereVia: (relation) => ({ [`${relation}Id`]: { in: [...deviceIds] } }),
    has: (id) => Boolean(id) && deviceIds.has(id),
  };
}

const MAX_AUDIT_ARGS = 500;
function auditArgs(args) {
  const text = JSON.stringify(args ?? {});
  return text.length > MAX_AUDIT_ARGS ? `${text.slice(0, MAX_AUDIT_ARGS)}…` : JSON.parse(text);
}

// Rough size of a result: the length of its longest list, or 1.
function rowCount(result) {
  if (!result || typeof result !== 'object') return 0;
  const lists = Object.values(result).filter(Array.isArray).map((l) => l.length);
  return lists.length ? Math.max(...lists) : 1;
}

/**
 * Call a tool as `user` with `access`.
 * @param {string} name
 * @param {Object} args
 * @param {Object} options
 * @param {Object} options.user    { id, role, ... }
 * @param {Object} options.access  { role, dataClasses, deviceScope } (api-token.service effectiveAccess)
 * @param {string} options.via     'mcp' | 'automation'
 * @param {string} [options.tokenId]
 * @param {Object} [options.req]   for the audit row's address and user agent
 * @returns {Promise<Object>} the tool's result
 * @throws {ToolError}
 */
async function callTool(name, args, { user, access, via, tokenId, req } = {}) {
  const started = Date.now();
  const tool = TOOLS.get(name);
  const entry = { via, tokenId: tokenId ?? null, args: auditArgs(args) };
  const finish = (outcome) => audit.record({
    action: 'ai.tool-call',
    entity: 'AiTool',
    entityId: name,
    userId: user?.id ?? 'unknown',
    changes: { ...entry, dataClass: tool?.dataClass ?? null, ms: Date.now() - started, ...outcome },
    req,
  });

  try {
    // A tool the caller may not use is indistinguishable from one that doesn't exist.
    if (!tool || !allows(tool, access)) throw new ToolError('UNKNOWN_TOOL', `No tool named ${name}`);
    const { value, errors } = validateArgs(tool.inputSchema, args);
    if (errors.length) throw new ToolError('INVALID_ARGUMENTS', errors.join('; '));
    const scope = await resolveScope(access.deviceScope);
    const result = await tool.run(value, { user, access, scope });
    await finish({ ok: true, rows: rowCount(result) });
    return result;
  } catch (error) {
    const known = error instanceof ToolError;
    await finish({ ok: false, error: known ? error.code : 'FAILED' });
    if (known) throw error;
    logger.error('AI tool failed', { tool: name, error: error.message });
    throw new ToolError('FAILED', `${name} failed: the data could not be read`);
  }
}

function getTool(name) {
  return TOOLS.get(name) || null;
}

module.exports = { defineTool, visibleTools, callTool, resolveScope, allows, getTool, ToolError, TOOLS };
