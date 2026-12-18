const checkService = require('../services/checks/check.service');
const runStats = require('../services/run-stats');
const logger = require('../utils/logger');

/**
 * Service checks: the sweep that starts every due check
 * (services/checks/check.service.js). The sweep itself is quick: each check
 * runs in the background, under the service's concurrency limit, so a slow
 * target never makes the sweep overrun.
 */
module.exports = (queue) => {
  queue.process('sweep', async () => {
    const outcome = await runStats.track(checkService.RUN_STATS_JOB, { manual: false, items: (r) => r.started },
      () => checkService.sweep());
    if (outcome.skipped === true) logger.debug(`Check sweep skipped: ${outcome.reason}`);
    return outcome;
  });

  const interval = parseInt(process.env.CHECK_SWEEP_INTERVAL, 10) || 15000;
  const enabled = process.env.CHECKS_ENABLED !== 'false';

  (async () => {
    // Bull keys a repeatable by its interval: drop one left by another setting.
    for (const job of await queue.getRepeatableJobs()) {
      if (job.name === 'sweep' && (!enabled || Number(job.every) !== interval)) await queue.removeRepeatableByKey(job.key);
    }
    if (!enabled) {
      runStats.forget(checkService.RUN_STATS_JOB);
      logger.info('Service checks disabled via CHECKS_ENABLED');
      return;
    }
    runStats.expect(checkService.RUN_STATS_JOB, { label: 'Service checks', intervalMs: interval, overrunAlert: false });
    await queue.add('sweep', {}, {
      repeat: { every: interval }, jobId: 'checks-recurring', removeOnComplete: true, removeOnFail: 20, attempts: 1,
    });
    logger.info(`Service check sweep scheduled every ${interval}ms`);
  })().catch((error) => logger.error(`Could not schedule service checks: ${error.message}`));
};
