/**
 * Reports settings: the one time zone report days follow. Single ReportConfig
 * row; no zone set means the server's own (often UTC in a container). Every
 * role reads it (reports say which zone they use), admins change it. Days
 * already recorded keep the boundaries they were recorded with.
 */
const { getPrisma } = require('../../config/database');
const audit = require('../audit.service');
const { isTimeZone } = require('../../utils/zoned-days');

const CACHE_MS = 30 * 1000;

class ReportConfigError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const serverTimeZone = () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isTimeZone(zone) ? zone : 'UTC';
};

let cached = null; // { at, row }

async function getRow() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.row;
  const row = await getPrisma().reportConfig.findFirst({ orderBy: { createdAt: 'asc' } });
  cached = { at: Date.now(), row };
  return row;
}

function invalidate() {
  cached = null;
}

function view(row) {
  const server = serverTimeZone();
  // A zone this Node no longer knows falls back rather than stopping the recorder.
  const chosen = row?.timeZone && isTimeZone(row.timeZone) ? row.timeZone : null;
  return { timeZone: chosen, serverTimeZone: server, activeTimeZone: chosen || server };
}

async function get() {
  return view(await getRow());
}

/** The zone in force. */
async function timeZone() {
  return (await get()).activeTimeZone;
}

/** Admin save: { timeZone: name, or null/'' for the server's }. */
async function update(body = {}, user, req) {
  if (body.timeZone === undefined) throw new ReportConfigError('timeZone is required (null for the server\'s own)');
  const zone = body.timeZone === null || body.timeZone === '' ? null : body.timeZone;
  if (zone !== null && !isTimeZone(zone)) throw new ReportConfigError('timeZone must be a time zone name, such as Europe/Paris');
  const prisma = getPrisma();
  const before = await prisma.reportConfig.findFirst({ orderBy: { createdAt: 'asc' } });
  const data = { timeZone: zone, updatedById: user.id };
  const row = before
    ? await prisma.reportConfig.update({ where: { id: before.id }, data })
    : await prisma.reportConfig.create({ data });
  invalidate();
  if ((before?.timeZone ?? null) !== zone) {
    await audit.record({ action: 'reports.updated', entity: 'ReportConfig', entityId: row.id, userId: user.id, changes: { timeZone: zone }, req });
  }
  return view(row);
}

module.exports = {
  get, update, timeZone, invalidate, ReportConfigError,
};
