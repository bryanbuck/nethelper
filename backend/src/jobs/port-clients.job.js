const portClientService = require('../services/ports/port-client.service');
const portClientConfig = require('../services/ports/port-client-config.service');
const runStats = require('../services/run-stats');
const logger = require('../utils/logger');

module.exports = (queue) => {
  // Port Identity: scheduled and on-demand wired-client collection (one job at a time).
  queue.process('collect', async (job) => {
    const { deviceIds, triggeredBy } = job.data || {};
    const trigger = job.opts?.repeat ? 'scheduled' : 'manual';
    // A job queued before collection was turned off.
    if (!portClientService.collection.enabled) return { skipped: true, reason: 'collection is off' };
    if (trigger === 'manual') {
      logger.info(`Port client collection triggered by user ${triggeredBy} for ${deviceIds?.length || 'all'} switch(es)`);
    }
    // Timed against the collection interval; a scheduled run that finds the
    // last one still going is skipped (services/run-stats.js).
    const outcome = await runStats.track(portClientConfig.RUN_STATS_JOB, { manual: trigger === 'manual', items: (r) => r.total },
      () => portClientService.collectAll({ deviceIds, trigger }));
    if (outcome.skipped === true) {
      logger.warn(`Port client collection skipped: ${outcome.reason}`);
      return outcome;
    }
    const { results, ...summary } = outcome;
    return { ...summary, failedDevices: results.filter((r) => r.status === 'failed').map((r) => r.name) };
  });

  // The saved settings (Settings -> Data collection) decide the interval and
  // whether the repeatable job exists; PORT_CLIENTS_ENABLED=false is a hard off.
  portClientConfig.syncSchedule()
    .catch((error) => logger.error(`Could not schedule port client collection: ${error.message}`));
};
