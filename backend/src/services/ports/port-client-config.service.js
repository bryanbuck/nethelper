/**
 * Port Identity collection settings (Settings -> Data collection, admin only).
 *
 * One PortClientConfig row: on/off and the interval. With no row the
 * PORT_CLIENTS_ENABLED / PORT_CLIENT_INTERVAL environment values apply, and
 * PORT_CLIENTS_ENABLED=false stays a hard off whatever the row says ("turned
 * off on the server"). A save re-registers the Bull repeatable job, like
 * appBackupService.syncSchedule(). Turning collection off keeps notes and
 * sightings; purgeClients() is the separate, explicit way to drop sightings.
 */

const { getPrisma } = require('../../config/database');
const { getQueue } = require('../../config/bull');
const portClientService = require('./port-client.service');
const runStats = require('../run-stats');
const alertService = require('../alert.service');
const stpAlerts = require('./stp-alerts');
const expectedAlerts = require('./expected-alerts');
const logger = require('../../utils/logger');

const SCHEDULE_JOB_ID = 'port-clients-recurring';
// The collection's name in run-stats.js.
const RUN_STATS_JOB = 'port-clients';
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;

class ConfigError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const envInterval = () => {
  const n = Number(process.env.PORT_CLIENT_INTERVAL);
  return Number.isFinite(n) && n > 0 ? n : 1800000;
};
const serverDisabled = () => process.env.PORT_CLIENTS_ENABLED === 'false';

function emit(event, payload) {
  try {
    const { getIO } = require('../../websocket/socket.handler');
    getIO().emit(event, payload);
  } catch (error) {
    logger.debug(`port-clients: could not emit ${event}: ${error.message}`);
  }
}

class PortClientConfigService {
  async getRow() {
    return getPrisma().portClientConfig.findFirst({ orderBy: { createdAt: 'asc' } });
  }

  /**
   * What applies now.
   * @returns {{ enabled: boolean, intervalMs: number, reason: null|'settings'|'server' }}
   *   enabled is false when either the setting or the server turned it off;
   *   reason says which ('server' wins).
   */
  effective(row) {
    const wanted = row ? row.enabled : true;
    const intervalMs = row?.intervalMs || envInterval();
    if (serverDisabled()) return { enabled: false, intervalMs, reason: 'server' };
    return { enabled: wanted, intervalMs, reason: wanted ? null : 'settings' };
  }

  /** The Settings card: the saved values, what applies, and what is stored. */
  async get() {
    const prisma = getPrisma();
    const row = await this.getRow();
    const eff = this.effective(row);
    const [clients, switches, lastRead] = await Promise.all([
      prisma.portClient.count({ where: { state: { not: 'gone' } } }),
      prisma.portReadState.findMany({ where: { lastSuccessAt: { not: null } }, distinct: ['deviceId'], select: { deviceId: true } }),
      prisma.portReadState.aggregate({ _max: { lastSuccessAt: true } }),
    ]);
    return {
      enabled: row ? row.enabled : true,
      intervalMs: eff.intervalMs,
      active: eff.enabled,
      serverDisabled: serverDisabled(),
      limits: { minIntervalMs: MIN_INTERVAL_MS, maxIntervalMs: MAX_INTERVAL_MS },
      stored: { clients, switches: switches.length, lastSuccessAt: lastRead._max.lastSuccessAt },
      updatedAt: row?.updatedAt || null,
    };
  }

  async save(body = {}, userId = null) {
    const data = {};
    if ('enabled' in body) {
      if (typeof body.enabled !== 'boolean') throw new ConfigError('enabled must be true or false');
      data.enabled = body.enabled;
    }
    if ('intervalMs' in body) {
      const n = Number(body.intervalMs);
      if (!Number.isInteger(n) || n < MIN_INTERVAL_MS || n > MAX_INTERVAL_MS) {
        throw new ConfigError('intervalMs must be between 5 minutes and 24 hours');
      }
      data.intervalMs = n;
    }
    if (!Object.keys(data).length) throw new ConfigError('Nothing to save');

    const prisma = getPrisma();
    const row = await this.getRow();
    const saved = row
      ? await prisma.portClientConfig.update({ where: { id: row.id }, data: { ...data, updatedById: userId } })
      : await prisma.portClientConfig.create({
        data: { enabled: true, intervalMs: envInterval(), ...data, updatedById: userId },
      });
    const eff = await this.syncSchedule(saved);
    if (!eff.enabled) await this.clearPortAlerts();
    return this.get();
  }

  /**
   * The alerts only Port Identity reads clear (a guard-held port, a missing
   * pinned device): with collection off or its data gone no read will, so
   * resolve them now. Never throws (the alert service doesn't).
   */
  async clearPortAlerts() {
    await alertService.clearExcept(stpAlerts.RULE, []);
    await expectedAlerts.clearAll();
  }

  /**
   * Apply the settings: the collector's interval and on/off state, and the
   * one repeatable `collect` job. Called at startup and on save.
   */
  async syncSchedule(row) {
    const config = row === undefined ? await this.getRow() : row;
    const eff = this.effective(config);
    portClientService.configure(eff);

    const queue = getQueue('portClients');
    // A changed interval would otherwise leave the old repeatable job running too.
    for (const job of await queue.getRepeatableJobs()) {
      if (job.name === 'collect') await queue.removeRepeatableByKey(job.key).catch(() => {});
    }
    if (eff.enabled) {
      runStats.expect(RUN_STATS_JOB, { label: 'Port client collection', intervalMs: eff.intervalMs });
      await queue.add('collect', {}, {
        repeat: { every: eff.intervalMs },
        jobId: SCHEDULE_JOB_ID,
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: 20,
      });
      logger.info(`Port client collection scheduled every ${eff.intervalMs}ms`);
    } else {
      runStats.forget(RUN_STATS_JOB);
      logger.info(`Port client collection is off (${eff.reason === 'server' ? 'PORT_CLIENTS_ENABLED' : 'Settings'})`);
    }
    return eff;
  }

  /**
   * Delete every collected client sighting and read state. Port notes and
   * their history are the user's and stay. The next read starts over.
   */
  async purgeClients() {
    const prisma = getPrisma();
    const [clients, states] = await prisma.$transaction([
      prisma.portClient.deleteMany({}),
      prisma.portReadState.deleteMany({}),
    ]);
    logger.info(`Port clients purged: ${clients.count} sighting(s), ${states.count} read state(s)`);
    emit('ports:updated', { deviceId: null });
    await this.clearPortAlerts();
    return { clients: clients.count, readStates: states.count };
  }
}

module.exports = new PortClientConfigService();
module.exports.ConfigError = ConfigError;
module.exports.RUN_STATS_JOB = RUN_STATS_JOB;
module.exports.MIN_INTERVAL_MS = MIN_INTERVAL_MS;
module.exports.MAX_INTERVAL_MS = MAX_INTERVAL_MS;
