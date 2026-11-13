const topologyService = require('../services/topology/topology.service');
const runStats = require('../services/run-stats');
const logger = require('../utils/logger');

const JOB = 'topology';

module.exports = (queue) => {
  // Scheduled and on-demand neighbor collection (one job runs at a time).
  queue.process('collect', async (job) => {
    const { deviceIds, triggeredBy } = job.data || {};
    const trigger = job.opts?.repeat ? 'scheduled' : 'manual';
    if (trigger === 'manual') {
      logger.info(`Topology collection triggered by user ${triggeredBy} for ${deviceIds?.length || 'all'} device(s)`);
    }
    // Timed against the collection interval; a scheduled run that finds the
    // last one still going is skipped (services/run-stats.js).
    const outcome = await runStats.track(JOB, { manual: trigger === 'manual', items: (r) => r.total }, () => topologyService.collectAll({ deviceIds, trigger }));
    if (outcome.skipped === true) {
      logger.warn(`Topology collection skipped: ${outcome.reason}`);
      return outcome;
    }
    const { results, ...summary } = outcome;
    return { ...summary, failedDevices: results.filter((r) => r.status === 'failed').map((r) => r.name) };
  });

  const interval = parseInt(process.env.TOPOLOGY_INTERVAL, 10) || 21600000;
  const enabled = process.env.TOPOLOGY_ENABLED !== 'false';

  (async () => {
    // A changed interval would otherwise leave the old repeatable job running too.
    const repeatables = await queue.getRepeatableJobs();
    for (const job of repeatables) {
      if (job.name === 'collect' && (!enabled || Number(job.every) !== interval)) {
        await queue.removeRepeatableByKey(job.key);
      }
    }
    if (enabled) {
      runStats.expect(JOB, { label: 'Topology collection', intervalMs: interval });
      await queue.add('collect', {}, {
        repeat: { every: interval },
        jobId: 'topology-recurring',
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: 20,
      });
      logger.info(`Topology collection scheduled every ${interval}ms`);
    } else {
      logger.info('Topology collection disabled via TOPOLOGY_ENABLED');
    }
  })().catch((error) => logger.error(`Could not schedule topology collection: ${error.message}`));
};
