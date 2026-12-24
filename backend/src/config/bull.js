const Queue = require('bull');
const logger = require('../utils/logger');

const queues = {};
// Jobs finished per queue since the last takeThroughput() (System Status page).
const throughput = {};

/**
 * Creates a new Bull queue with standardized configuration for job processing.
 * Sets up Redis connection, default job options including retry logic, cleanup settings,
 * and error handling. Each queue is configured with exponential backoff for failed jobs.
 * 
 * @param {string} name - The name of the queue to create
 * @param {Object} [settings] - Bull's advanced queue settings
 * @returns {Queue} Configured Bull queue instance
 */
function createQueue(name, settings) {
  const queue = new Queue(name, {
    ...(settings && { settings }),
    redis: {
      host: process.env.REDIS_HOST,
      port: process.env.REDIS_PORT,
      password: process.env.REDIS_PASSWORD,
    },
    defaultJobOptions: {
      removeOnComplete: 100,
      removeOnFail: 50,
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000,
      },
    },
  });

  queue.on('error', (error) => {
    logger.error(`Queue ${name} error:`, error);
  });

  throughput[name] = { completed: 0, failed: 0 };
  queue.on('completed', () => {
    throughput[name].completed += 1;
  });

  queue.on('failed', (job, err) => {
    throughput[name].failed += 1;
    logger.error(`Job ${job.id} in queue ${name} failed:`, err);
  });

  return queue;
}

/**
 * Initializes all application job queues and their processors.
 * Creates queues for automation execution, device synchronization, notifications,
 * and cleanup tasks. Also imports and initializes the corresponding job processors
 * to handle queue processing.
 * 
 * @returns {Promise<void>} Promise that resolves when all queues are initialized
 */
async function initializeQueues() {
  // Create queues
  // Bull starts a job again when the process running it died. An automation's
  // steps can't be repeated safely (runs.js), so its job fails instead.
  queues.automation = createQueue('automation', { maxStalledCount: 0 });
  // Runs that call a model, apart so they can't hold up the others (runs.js).
  queues.automationAi = createQueue('automation-ai', { maxStalledCount: 0 });
  queues.deviceSync = createQueue('device-sync');
  queues.notification = createQueue('notification');
  queues.cleanup = createQueue('cleanup');
  queues.pingMonitor = createQueue('ping-monitor');
  queues.discovery = createQueue('discovery');
  queues.configBackup = createQueue('config-backup');
  queues.topology = createQueue('topology');
  queues.portClients = createQueue('port-clients');
  queues.appBackup = createQueue('app-backup');
  queues.checks = createQueue('checks');

  // Import and initialize job processors
  require('../jobs/automation.job')(queues.automation);
  require('../jobs/automation.job').processRuns(queues.automationAi);
  require('../jobs/device-sync.job')(queues.deviceSync);
  require('../jobs/ping-monitor.job')(queues.pingMonitor);
  require('../jobs/discovery.job')(queues.discovery);
  require('../jobs/config-backup.job')(queues.configBackup);
  require('../jobs/topology.job')(queues.topology);
  require('../jobs/port-clients.job')(queues.portClients);
  require('../jobs/notification.job')(queues.notification);
  require('../jobs/app-backup.job')(queues.appBackup);
  require('../jobs/checks.job')(queues.checks);

  logger.info('All job queues initialized');
}

/**
 * Retrieves a previously initialized queue by name.
 * Provides access to specific queues for adding jobs or monitoring status.
 * Throws an error if the requested queue hasn't been initialized.
 * 
 * @param {string} name - The name of the queue to retrieve
 * @returns {Queue} The requested Bull queue instance
 * @throws {Error} If the queue doesn't exist
 */
function getQueue(name) {
  if (!queues[name]) {
    throw new Error(`Queue ${name} not found`);
  }
  return queues[name];
}

/**
 * Close every queue (stops workers taking new jobs, releases Redis connections).
 * Called during graceful shutdown.
 */
async function closeQueues() {
  await Promise.allSettled(Object.values(queues).map((q) => q.close()));
  logger.info('Job queues closed');
}

/** Every initialized queue as [{ name, queue }], name being the Bull queue name. */
function listQueues() {
  return Object.values(queues).map((queue) => ({ name: queue.name, queue }));
}

/**
 * Completed/failed job counts per queue since the previous call, then reset.
 * Counts only jobs this process ran (single instance).
 */
function takeThroughput() {
  const taken = {};
  for (const [name, counts] of Object.entries(throughput)) {
    taken[name] = { ...counts };
    counts.completed = 0;
    counts.failed = 0;
  }
  return taken;
}

module.exports = {
  initializeQueues,
  getQueue,
  closeQueues,
  listQueues,
  takeThroughput,
};
