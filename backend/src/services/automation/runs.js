/**
 * Queue engine runs: one Execution row and one 'run' job per target device,
 * or a single deviceless run when there are no targets.
 *
 * Two queues with the same jobs (jobs/automation.job.js): a run that will call
 * a model goes in `automation-ai`, everything else in `automation`. An AI
 * step can take half an hour, and more of them wait their turn (Settings → AI
 * "Calls at once"), so in one queue they would hold up every other automation.
 */

const { getPrisma } = require('../../config/database');
const { parseGraph, nodeKey, isEnabled } = require('./graph');

const AI_STEPS = ['action:ai-analyze', 'action:ai-investigate'];

// A run executes at most once: a retry could repeat steps that already ran
// (raise an alert, take a backup). The queue's default is 3 attempts. One cut
// off by a crash isn't repeated either (config/bull.js maxStalledCount): it is
// marked failed (jobs/automation.job.js interrupted()).
const RUN_JOB_OPTIONS = { attempts: 1, removeOnComplete: 100, removeOnFail: 100 };

/**
 * The queue (config/bull.js getQueue name) for a run of this workflow.
 * @param {Array} elements
 * @param {Set<string>} [finished] ids of steps a resumed run won't run again:
 *   one with only its actions left doesn't wait behind AI steps
 */
function queueFor(elements, finished = new Set()) {
  const calls = parseGraph(elements).nodes.some((n) => isEnabled(n) && AI_STEPS.includes(nodeKey(n)) && !finished.has(n.id));
  return calls ? 'automationAi' : 'automation';
}

async function queueRuns({ automationId, elements, devices, trigger, userId = null }) {
  const prisma = getPrisma();
  const targets = devices.length ? devices : [null];
  const executions = await Promise.all(targets.map((device) => prisma.execution.create({
    data: { automationId, deviceId: device?.id || null, userId, status: 'pending', trigger },
    include: { device: { select: { id: true, name: true, serial: true } } },
  })));

  const { getQueue } = require('../../config/bull');
  const queue = getQueue(queueFor(elements));
  await Promise.all(executions.map((execution) => queue.add('run', {
    automationId,
    executionId: execution.id,
    deviceId: execution.deviceId,
    trigger,
  }, RUN_JOB_OPTIONS)));
  return executions;
}

module.exports = { queueRuns, queueFor, RUN_JOB_OPTIONS };
