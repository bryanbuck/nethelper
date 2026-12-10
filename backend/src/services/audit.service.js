/**
 * The audit trail (`AuditLog`). Who did what to which record, for the actions
 * worth answering for later: API tokens created, changed and revoked, and
 * (ROADMAP item 25) every MCP tool call and model call.
 *
 * `record()` never throws and never blocks the caller's answer on the write:
 * an audit row that can't be written is logged, the action still happens.
 * `changes` must never carry a secret (a token, a password, a key): pass the
 * fields that changed and their new public values only.
 */
const { getPrisma } = require('../config/database');
const logger = require('../utils/logger');

const MAX_USER_AGENT = 300;

/** Request context for an audit row: client address and user agent. */
function fromRequest(req) {
  return {
    ipAddress: req?.ip || null,
    userAgent: (req?.get?.('User-Agent') || '').slice(0, MAX_USER_AGENT) || null,
  };
}

/**
 * @param {Object} entry
 * @param {string} entry.action   e.g. 'api-token.created'
 * @param {string} entry.entity   model name, e.g. 'ApiToken'
 * @param {string} entry.entityId
 * @param {string} entry.userId   who did it
 * @param {Object} [entry.changes]
 * @param {Object} [entry.req]    the Express request, for address and user agent
 * @returns {Promise<Object|null>} the row, or null when it couldn't be written
 */
async function record({ action, entity, entityId, userId, changes, req, ipAddress, userAgent }) {
  try {
    const context = req ? fromRequest(req) : {};
    return await getPrisma().auditLog.create({
      data: {
        action,
        entity,
        entityId: String(entityId),
        userId: String(userId),
        changes: changes ?? undefined,
        ipAddress: ipAddress ?? context.ipAddress ?? null,
        userAgent: userAgent ?? context.userAgent ?? null,
      },
    });
  } catch (error) {
    logger.warn('Audit record not written', { action, entity, error: error.message });
    return null;
  }
}

module.exports = { record, fromRequest };
