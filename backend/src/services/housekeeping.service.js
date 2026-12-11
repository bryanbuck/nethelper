/**
 * Daily cleanup of rows no other retention reaches. The per-feature prunes
 * (device events, alerts, finished runs, cloud alarms, port clients, topology
 * changes, a backup schedule's successful backups) each skip something:
 *
 *  - Work that never finished. A backup, cloud-scope backup, automation run or
 *    discovery scan still "pending" or "running" a day after it began belongs
 *    to a process that is gone (a restart or a crash mid-run). It is marked
 *    failed, so it stops showing as in progress, a stuck discovery scan stops
 *    refusing new ones, and the retention below (and the run-history prune)
 *    can reach it.
 *  - Failed backups. Schedule retention only counts successes; a failed row
 *    has no file, and they add up on a fleet with a few unreachable devices.
 *  - User Approval waits whose expiry job was lost (Redis flushed): an
 *    approval still pending past its expiry counts as expired, and its run
 *    goes on down the "not approved" branch.
 *  - Discovery scans and their hosts, which were only ever deleted by hand.
 *    The newest finished scan is kept whatever its age (the address lookup
 *    and the Network Map read it).
 *
 * An in-process timer, like the other prunes. Every step is on its own: one
 * failing never stops the rest. Never throws.
 */
const { getPrisma } = require('../config/database');
const logger = require('../utils/logger');

const DAY_MS = 24 * 3600 * 1000;
// Longer than any real run: a /16 discovery sweep or a whole-fleet backup
// finishes within hours.
const STALE_RUN_MS = DAY_MS;
const INTERRUPTED = 'Interrupted: NetHelper stopped or restarted before this finished';

const days = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

class HousekeepingService {
  constructor() {
    this.timer = null;
    this.lastRun = null;
  }

  /** Now and then daily (server start). */
  start() {
    this.stop();
    this.timer = setInterval(() => this.run(), DAY_MS);
    this.timer.unref?.();
    this.run();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Mark work that never finished as failed. */
  async failInterrupted(now = new Date()) {
    const prisma = getPrisma();
    const stale = { status: { in: ['pending', 'running'] }, createdAt: { lt: new Date(now.getTime() - STALE_RUN_MS) } };
    const [backups, scopes, runs, scans] = await Promise.all([
      prisma.configBackup.updateMany({ where: stale, data: { status: 'failed', error: INTERRUPTED } }),
      prisma.scopeBackup.updateMany({ where: stale, data: { status: 'failed', error: INTERRUPTED } }),
      prisma.execution.updateMany({ where: stale, data: { status: 'failed', error: INTERRUPTED, completedAt: now } }),
      prisma.discoveryScan.updateMany({ where: stale, data: { status: 'failed', error: INTERRUPTED, completedAt: now } }),
    ]);
    return { backups: backups.count, scopes: scopes.count, runs: runs.count, scans: scans.count };
  }

  /** Delete failed device and cloud-scope backup rows past BACKUP_FAILED_RETENTION_DAYS. */
  async pruneFailedBackups(now = new Date()) {
    const prisma = getPrisma();
    const where = { status: 'failed', createdAt: { lt: new Date(now.getTime() - days('BACKUP_FAILED_RETENTION_DAYS', 90) * DAY_MS) } };
    const [backups, scopes] = await Promise.all([
      prisma.configBackup.deleteMany({ where }),
      prisma.scopeBackup.deleteMany({ where }),
    ]);
    return { backups: backups.count, scopes: scopes.count };
  }

  /** Delete discovery scans (their hosts cascade) past DISCOVERY_SCAN_RETENTION_DAYS, keeping the newest finished one. */
  async pruneDiscoveryScans(now = new Date()) {
    const prisma = getPrisma();
    const newest = await prisma.discoveryScan.findFirst({
      where: { status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const { count } = await prisma.discoveryScan.deleteMany({
      where: {
        status: { in: ['completed', 'failed', 'cancelled'] },
        createdAt: { lt: new Date(now.getTime() - days('DISCOVERY_SCAN_RETENTION_DAYS', 90) * DAY_MS) },
        ...(newest && { id: { not: newest.id } }),
      },
    });
    return { scans: count };
  }

  async run(now = new Date()) {
    const result = {};
    const steps = {
      interrupted: () => this.failInterrupted(now),
      failedBackups: () => this.pruneFailedBackups(now),
      discovery: () => this.pruneDiscoveryScans(now),
      approvals: async () => ({ expired: await require('./automation/approvals').expireOverdue() }),
    };
    for (const [name, step] of Object.entries(steps)) {
      try {
        result[name] = await step();
      } catch (error) {
        result[name] = { error: error.message };
        logger.warn(`housekeeping: ${name} failed: ${error.message}`);
      }
    }
    const { interrupted: i = {}, failedBackups: f = {}, discovery: d = {} } = result;
    const stuck = (i.backups || 0) + (i.scopes || 0) + (i.runs || 0) + (i.scans || 0);
    if (stuck) logger.info(`housekeeping: marked ${stuck} unfinished item(s) as failed (${i.backups} backup, ${i.scopes} scope backup, ${i.runs} run, ${i.scans} scan)`);
    const pruned = (f.backups || 0) + (f.scopes || 0) + (d.scans || 0);
    if (pruned) logger.info(`housekeeping: deleted ${f.backups || 0} failed backup(s), ${f.scopes || 0} failed scope backup(s), ${d.scans || 0} discovery scan(s)`);
    if (result.approvals?.expired) logger.info(`housekeeping: expired ${result.approvals.expired} overdue approval(s)`);
    this.lastRun = { at: now.toISOString(), ...result };
    return result;
  }
}

const service = new HousekeepingService();
module.exports = service;
module.exports.HousekeepingService = HousekeepingService;
module.exports.STALE_RUN_MS = STALE_RUN_MS;
module.exports.INTERRUPTED = INTERRUPTED;
