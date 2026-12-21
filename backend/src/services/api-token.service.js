/**
 * Personal API tokens for the MCP server (ROADMAP item 25, phase 0).
 *
 * A token is `nh_` + 32 random bytes (base64url). Only its SHA-256 is stored:
 * the token has 256 bits of entropy, so a plain hash is enough and survives
 * an ENCRYPTION_KEY rotation. It is returned once, by create().
 *
 * What a token may do is decided at every use, not only at creation:
 *   role         the lower of the token's role and its owner's current role,
 *                so demoting a user demotes their tokens
 *   dataClasses  the classes it was given (constants/ai.js); `config` only
 *                while that role may read backup contents
 *   deviceScope  null = every device, { groupIds } = those groups only
 * Users create, list and revoke their own tokens (any role, capped at their
 * own; never the config class). Admins list and revoke everyone's and grant
 * or withdraw data classes, config included. An admin password reset revokes
 * the user's tokens. Tokens are accepted only by the MCP endpoint and, with
 * the `metrics` class, by GET /metrics; never by the REST API (middleware/auth.middleware.js refuses them).
 */
const crypto = require('crypto');
const { getPrisma } = require('../config/database');
const audit = require('./audit.service');
const logger = require('../utils/logger');
const {
  DATA_CLASSES, SELF_SERVICE_DATA_CLASSES, CONFIG_ROLES, ROLE_RANK, API_TOKEN,
} = require('../constants/ai');

const httpError = (status, message) => Object.assign(new Error(message), { statusCode: status });

/**
 * The metrics class only while the site allows metrics export (Settings ->
 * Monitoring). A token that already has it keeps it; the endpoints answer
 * 404 while export is off.
 */
async function assertMetricsAllowed(classes, had = []) {
  if (!classes.includes('metrics') || had.includes('metrics')) return;
  const monitoringConfig = require('./metrics/monitoring-config.service'); // eslint-disable-line global-require
  if (!(await monitoringConfig.metricsActive())) {
    throw httpError(400, 'Metrics export is turned off, so no token can have the metrics class. An admin can turn it on in Settings → Monitoring.');
  }
}
const DAY_MS = 24 * 60 * 60 * 1000;

const PUBLIC_FIELDS = {
  id: true,
  name: true,
  prefix: true,
  role: true,
  dataClasses: true,
  deviceScope: true,
  expiresAt: true,
  lastUsedAt: true,
  lastUsedIp: true,
  createdAt: true,
};

const looksLikeApiToken = (value) => typeof value === 'string' && value.startsWith(API_TOKEN.PREFIX);

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function generateToken() {
  const token = API_TOKEN.PREFIX + crypto.randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token), prefix: token.slice(API_TOKEN.PREFIX.length, API_TOKEN.PREFIX.length + API_TOKEN.DISPLAY_CHARS) };
}

const lowerRole = (a, b) => ((ROLE_RANK[a] ?? -1) <= (ROLE_RANK[b] ?? -1) ? a : b);

/**
 * What a token may do right now. Pure.
 * @param {{ role, dataClasses, deviceScope }} token
 * @param {{ role }} owner
 */
function effectiveAccess(token, owner) {
  const role = lowerRole(token.role, owner.role);
  const dataClasses = DATA_CLASSES.filter((c) => (token.dataClasses || []).includes(c)
    && (c !== 'config' || CONFIG_ROLES.includes(role)));
  const groupIds = Array.isArray(token.deviceScope?.groupIds) ? token.deviceScope.groupIds : null;
  return { role, dataClasses, deviceScope: groupIds ? { groupIds } : null };
}

function toPublic(row) {
  if (!row) return row;
  const { user, ...rest } = row;
  return {
    ...rest,
    expired: rest.expiresAt ? new Date(rest.expiresAt).getTime() <= Date.now() : false,
    ...(user && { user }),
  };
}

function normalizeName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) throw httpError(400, 'A name is required');
  if (trimmed.length > API_TOKEN.MAX_NAME_LENGTH) throw httpError(400, `Names are at most ${API_TOKEN.MAX_NAME_LENGTH} characters`);
  return trimmed;
}

function normalizeClasses(value, allowed) {
  if (value === undefined) return ['inventory', 'network'];
  if (!Array.isArray(value)) throw httpError(400, 'dataClasses must be a list');
  const unknown = value.filter((c) => !DATA_CLASSES.includes(c));
  if (unknown.length) throw httpError(400, `Unknown data class: ${unknown.join(', ')}`);
  const refused = value.filter((c) => !allowed.includes(c));
  if (refused.length) throw httpError(403, `Only an admin can grant the ${refused.join(', ')} class`);
  const classes = DATA_CLASSES.filter((c) => value.includes(c));
  if (!classes.length) throw httpError(400, 'Pick at least one data class');
  return classes;
}

async function normalizeScope(prisma, value) {
  if (value === undefined || value === null) return null;
  const groupIds = value?.groupIds;
  if (!Array.isArray(groupIds) || !groupIds.length || groupIds.some((id) => typeof id !== 'string')) {
    throw httpError(400, 'deviceScope is null (every device) or { groupIds: [...] }');
  }
  const unique = [...new Set(groupIds)];
  const found = await prisma.deviceGroup.findMany({ where: { id: { in: unique } }, select: { id: true } });
  if (found.length !== unique.length) throw httpError(400, 'A device group in the scope does not exist');
  return { groupIds: unique };
}

function normalizeExpiry(days) {
  const value = days === undefined || days === null ? API_TOKEN.DEFAULT_EXPIRY_DAYS : Number(days);
  if (!Number.isInteger(value) || value < 1 || value > API_TOKEN.MAX_EXPIRY_DAYS) {
    throw httpError(400, `Tokens expire after 1 to ${API_TOKEN.MAX_EXPIRY_DAYS} days`);
  }
  return new Date(Date.now() + value * DAY_MS);
}

/**
 * Create a token for the signed-in user.
 * @returns {{ token: string, apiToken: Object }} the token, shown once
 */
async function create(user, body = {}, req) {
  const prisma = getPrisma();
  const name = normalizeName(body.name);
  const role = body.role ?? user.role;
  if (!(role in ROLE_RANK)) throw httpError(400, 'Invalid role');
  if (ROLE_RANK[role] > ROLE_RANK[user.role]) throw httpError(403, 'A token cannot have a higher role than yours');
  const allowed = user.role === 'admin' ? DATA_CLASSES : SELF_SERVICE_DATA_CLASSES;
  const dataClasses = normalizeClasses(body.dataClasses, allowed);
  await assertMetricsAllowed(dataClasses);
  const deviceScope = await normalizeScope(prisma, body.deviceScope);
  const expiresAt = normalizeExpiry(body.expiresInDays);

  if (await prisma.apiToken.count({ where: { userId: user.id } }) >= API_TOKEN.MAX_PER_USER) {
    throw httpError(400, `You can have at most ${API_TOKEN.MAX_PER_USER} API tokens; revoke one first`);
  }

  const { token, tokenHash, prefix } = generateToken();
  const row = await prisma.apiToken.create({
    data: { userId: user.id, name, tokenHash, prefix, role, dataClasses, deviceScope: deviceScope ?? undefined, expiresAt },
    select: PUBLIC_FIELDS,
  });
  await audit.record({
    action: 'api-token.created',
    entity: 'ApiToken',
    entityId: row.id,
    userId: user.id,
    changes: { name, prefix, role, dataClasses, deviceScope, expiresAt },
    req,
  });
  logger.info('API token created', { tokenId: row.id, userId: user.id, role, dataClasses });
  return { token, apiToken: toPublic(row) };
}

async function listOwn(userId) {
  const rows = await getPrisma().apiToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, select: PUBLIC_FIELDS });
  return rows.map(toPublic);
}

async function listAll() {
  const rows = await getPrisma().apiToken.findMany({
    orderBy: { createdAt: 'desc' },
    select: { ...PUBLIC_FIELDS, user: { select: { id: true, name: true, email: true, role: true } } },
  });
  return rows.map(toPublic);
}

/** The caller's own token, or (admin) anyone's; another user's is a 404. */
async function findForActor(prisma, actor, id) {
  const row = await prisma.apiToken.findUnique({ where: { id }, select: { ...PUBLIC_FIELDS, userId: true } });
  if (!row || (row.userId !== actor.id && actor.role !== 'admin')) throw httpError(404, 'API token not found');
  return row;
}

async function revoke(actor, id, req) {
  const prisma = getPrisma();
  const row = await findForActor(prisma, actor, id);
  await prisma.apiToken.delete({ where: { id: row.id } });
  await audit.record({
    action: 'api-token.revoked',
    entity: 'ApiToken',
    entityId: row.id,
    userId: actor.id,
    changes: { name: row.name, prefix: row.prefix, owner: row.userId },
    req,
  });
  logger.info('API token revoked', { tokenId: row.id, ownerId: row.userId, revokedBy: actor.id });
}

/** Admin: replace a token's data classes (the way to grant config). */
async function setDataClasses(actor, id, dataClasses, req) {
  if (actor.role !== 'admin') throw httpError(403, 'Insufficient permissions');
  const prisma = getPrisma();
  const row = await findForActor(prisma, actor, id);
  const next = normalizeClasses(dataClasses, DATA_CLASSES);
  await assertMetricsAllowed(next, row.dataClasses);
  const updated = await prisma.apiToken.update({ where: { id: row.id }, data: { dataClasses: next }, select: PUBLIC_FIELDS });
  await audit.record({
    action: 'api-token.data-classes',
    entity: 'ApiToken',
    entityId: row.id,
    userId: actor.id,
    changes: { owner: row.userId, from: row.dataClasses, to: next },
    req,
  });
  logger.info('API token data classes changed', { tokenId: row.id, ownerId: row.userId, changedBy: actor.id, dataClasses: next });
  return toPublic(updated);
}

/**
 * Every token a user holds goes: their password changed (an admin reset it,
 * `reason` 'password-reset', or they changed it, 'password-change').
 */
async function revokeAllForUser(userId, actorId, req, { reason = 'password-reset' } = {}) {
  const { count } = await getPrisma().apiToken.deleteMany({ where: { userId } });
  if (count) {
    await audit.record({
      action: 'api-token.revoked-all',
      entity: 'User',
      entityId: userId,
      userId: actorId,
      changes: { count, reason },
      req,
    });
  }
  return count;
}

/**
 * Check a presented token. Returns null for an unknown or expired token, else
 * the owner as the request's user (with the effective role) and the token's
 * effective access. Stamps lastUsedAt at most once a minute, best effort.
 */
async function verify(token, { ip } = {}) {
  if (!looksLikeApiToken(token)) return null;
  const prisma = getPrisma();
  const row = await prisma.apiToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, email: true, name: true, role: true } } },
  });
  if (!row || !row.user) return null;
  if (new Date(row.expiresAt).getTime() <= Date.now()) return { expired: true };

  const access = effectiveAccess(row, row.user);
  const now = Date.now();
  if (!row.lastUsedAt || now - new Date(row.lastUsedAt).getTime() >= API_TOKEN.TOUCH_INTERVAL_MS) {
    prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date(now), lastUsedIp: ip || null } })
      .catch((error) => logger.debug('API token lastUsedAt not written', { tokenId: row.id, error: error.message }));
  }
  return {
    user: { ...row.user, role: access.role },
    apiToken: { id: row.id, name: row.name, ...access },
  };
}

module.exports = {
  create,
  listOwn,
  listAll,
  revoke,
  setDataClasses,
  revokeAllForUser,
  verify,
  effectiveAccess,
  hashToken,
  looksLikeApiToken,
  generateToken,
};
