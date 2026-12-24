/**
 * Runs one automation for one device (or none) through the graph engine
 * (services/automation/engine.js), from two queues: `automation`, and
 * `automation-ai` for runs that call a model (services/automation/runs.js).
 *
 * Job 'run': { automationId, executionId?, deviceId?, alertId?, configChange?, trigger }.
 * Run Now and schedules create the Execution row up front (executionId);
 * alert-triggered runs create it here. A run cancelled while pending never
 * starts; one cancelled while running stops before its next step. One cut off
 * when NetHelper stopped is marked failed and never repeated.
 *
 * Job 'scheduled': { scheduleId }, a cron tick of an automation's Schedule
 * trigger (services/automation/schedule.service.js), which queues the runs.
 *
 * A run that reaches a User Approval step ends this job as `waiting`
 * (services/automation/approvals.js records what it waits for). Job
 * 'resume': { executionId } goes on once a decision arrives, with the graph
 * as it ran; job 'approval-expire': { approvalId } ends an unanswered wait.
 */

const { getPrisma } = require('../config/database');
const engine = require('../services/automation/engine');
const scheduleService = require('../services/automation/schedule.service');
const approvals = require('../services/automation/approvals');
const runStats = require('../services/run-stats');
const { readConfig, withoutConfig } = require('../services/automation/run-privacy');
const logger = require('../utils/logger');
const { INTERRUPTED } = require('../services/housekeeping.service');

// Executions running in this process.
const active = new Set();

function emit(event, payload) {
  try {
    const { getIO } = require('../websocket/socket.handler');
    getIO().emit(event, payload);
  } catch {
    // Socket.io not initialised (tests).
  }
}

/**
 * A run whose process died before it finished: Bull fails its job (the queue
 * never repeats one), and its row would otherwise read as running until
 * housekeeping. No-op for a row that finished or was cancelled.
 */
async function interrupted({ executionId }) {
  if (!executionId || active.has(executionId)) return;
  const prisma = getPrisma();
  const completedAt = new Date();
  const { count } = await prisma.execution.updateMany({
    where: { id: executionId, status: 'running' },
    data: { status: 'failed', error: INTERRUPTED, completedAt },
  });
  if (!count) return;
  // A 'resume' job names only the run.
  const { automationId, deviceId = null, trigger } = await prisma.execution.findUnique({
    where: { id: executionId }, select: { automationId: true, deviceId: true, trigger: true },
  }) || {};
  const automation = automationId ? await prisma.automation.findUnique({ where: { id: automationId }, select: { id: true, name: true } }) : null;
  emit('automation:completed', {
    executionId, automationId, automation, deviceId, status: 'failed', output: null, error: INTERRUPTED, duration: null, trigger,
  });
  logger.warn('Automation run interrupted', { automationId, executionId, trigger });
}

/**
 * @param {Object} data - the job's data
 * @param {(executionId: string) => Promise} [onCreated] - told the id of an
 *   Execution created here, so an interrupted run can be found again
 */
async function runAutomation({ automationId, executionId, deviceId, alertId, configChange, trigger }, onCreated) {
  const prisma = getPrisma();
  const automation = await prisma.automation.findUnique({
    where: { id: automationId },
    select: { id: true, name: true, elements: true, enabled: true },
  });
  if (!automation) throw new Error(`Automation ${automationId} not found`);

  const [device, alert] = await Promise.all([
    deviceId ? prisma.device.findUnique({ where: { id: deviceId } }) : null,
    alertId ? prisma.alert.findUnique({ where: { id: alertId } }) : null,
  ]);

  if (executionId) {
    const pending = await prisma.execution.findUnique({ where: { id: executionId }, select: { status: true } });
    if (!pending || pending.status === 'cancelled') return { executionId, status: 'cancelled' };
    if (pending.status === 'running') {
      // Started before, by a process that died: its steps may have run already.
      await interrupted({ executionId });
      return { executionId, status: 'failed' };
    }
  }

  const startedAt = new Date();
  const executionRow = executionId
    ? await prisma.execution.update({ where: { id: executionId }, data: { status: 'running', startedAt } })
    : await prisma.execution.create({
      data: { automationId, deviceId: device?.id || null, status: 'running', startedAt, trigger },
    });
  active.add(executionRow.id);
  if (!executionId && onCreated) {
    await onCreated(executionRow.id).catch((err) => logger.warn(`Automation run ${executionRow.id}: job not updated: ${err.message}`));
  }
  emit('automation:started', { executionId: executionRow.id, automationId, automation: { id: automation.id, name: automation.name }, deviceId: device?.id || null, trigger });

  return execute({
    automation,
    execution: { id: executionRow.id, trigger },
    device,
    alert,
    alertId,
    configChange,
    check: () => {
      if (!automation.enabled) throw new Error('The automation is disabled');
      if (alertId && !alert) throw new Error('The alert that triggered this run no longer exists');
    },
  });
}

/**
 * Run the engine (a new pass, or a resumed one) and record the outcome: a
 * finished run gets its status, duration and output; a waiting one records
 * its approvals. The duration is working time: a run that paused adds each
 * pass, not the wait (`execution.worked`, saved with the row at each pause).
 */
async function execute(pass) {
  active.add(pass.execution.id);
  try {
    return await runPass(pass);
  } finally {
    active.delete(pass.execution.id);
  }
}

async function runPass({ automation, execution, device, alert, alertId, configChange, check, resume }) {
  const prisma = getPrisma();
  const passStartedAt = Date.now();
  const worked = () => (execution.worked || 0) + (Date.now() - passStartedAt);
  const shouldStop = async () => {
    const row = await prisma.execution.findUnique({ where: { id: execution.id }, select: { status: true } });
    return row?.status === 'cancelled';
  };
  const summary = { id: automation.id, name: automation.name };
  const trigger = execution.trigger;

  let status = 'failed';
  let output = null;
  let error = null;
  let result = null;
  try {
    check();
    result = await engine.run(automation, { device, alert, configChange, executionId: execution.id, shouldStop }, resume || {});
    status = result.status;
    output = { trigger, results: result.results };
    const failures = result.results.filter((r) => r.status === 'failed');
    if (failures.length) error = failures.map((r) => `${r.label}: ${r.error}`).join('; ');
  } catch (err) {
    error = err.message;
    output = { trigger, results: [] };
    status = 'failed';
  }

  if (status === 'waiting') {
    // Cancelled while this pass ran: the cancel route already closed the row.
    const { count } = await prisma.execution.updateMany({ where: { id: execution.id, status: 'running' }, data: { status, output, error, duration: worked() } });
    if (!count) return { executionId: execution.id, status: 'cancelled' };
    await approvals.request({ execution, automation, device, alertId: alertId || alert?.id || null, configChange, result });
    emit('automation:waiting', { executionId: execution.id, automationId: automation.id, automation: summary, deviceId: device?.id || null, trigger });
    logger.info('Automation run waiting for approval', { automationId: automation.id, executionId: execution.id });
    return { executionId: execution.id, status };
  }

  const completedAt = new Date();
  const duration = worked();
  await prisma.execution.update({
    where: { id: execution.id },
    data: { status, completedAt, duration, output, error },
  });
  await prisma.automation.update({ where: { id: automation.id }, data: { lastRun: completedAt } });
  // Everyone signed in gets this, so an answer from config data stays out; a
  // page that may show it reloads the run (`restricted`).
  const seen = readConfig(output.results) ? { error: withoutConfig({ output, error }).error, restricted: true } : { output, error };
  emit('automation:completed', { executionId: execution.id, automationId: automation.id, automation: summary, deviceId: device?.id || null, status, ...seen, duration, trigger });
  logger.info('Automation run finished', { automationId: automation.id, executionId: execution.id, status, trigger });
  return { executionId: execution.id, status };
}

/** Go on with a waiting run after a decision (or an expired wait). */
async function resumeAutomation({ executionId }) {
  const prisma = getPrisma();
  const row = await prisma.execution.findUnique({
    where: { id: executionId },
    select: { id: true, status: true, duration: true, trigger: true, automationId: true, deviceId: true },
  });
  if (!row || row.status !== 'waiting') return { executionId, status: row?.status || 'missing' };
  const inputs = await approvals.resumeInputs(executionId);
  if (!inputs) throw new Error(`Execution ${executionId} is waiting but has no approvals`);
  // Claim the run: a second resume queued for the same decision finds it running.
  const { count } = await prisma.execution.updateMany({ where: { id: executionId, status: 'waiting' }, data: { status: 'running' } });
  if (!count) return { executionId, status: 'running' };

  const automation = await prisma.automation.findUnique({ where: { id: row.automationId }, select: { id: true, name: true, enabled: true } });
  const [device, alert] = await Promise.all([
    row.deviceId ? prisma.device.findUnique({ where: { id: row.deviceId } }) : null,
    inputs.alertId ? prisma.alert.findUnique({ where: { id: inputs.alertId } }) : null,
  ]);
  emit('automation:resumed', { executionId, automationId: row.automationId, deviceId: row.deviceId || null });
  return execute({
    // The graph as it ran, not as it may have been edited since.
    automation: { id: row.automationId, name: automation?.name || 'Deleted automation', elements: inputs.elements },
    execution: { id: executionId, worked: row.duration, trigger: row.trigger },
    device,
    alert,
    alertId: inputs.alertId,
    configChange: inputs.configChange,
    check: () => {
      if (!automation?.enabled) throw new Error('The automation was disabled while it waited for approval');
    },
    resume: { resume: inputs.state, decisions: inputs.decisions },
  });
}

/**
 * Process runs from `queue`. Bull adds up the numbers and any of the workers
 * takes any job, so this makes 4 for the queue, for started and resumed runs
 * alike.
 */
function processRuns(queue) {
  queue.process('run', 2, (job) => runAutomation(job.data, (executionId) => job.update({ ...job.data, executionId })));
  queue.on('failed', (job) => {
    if (!['run', 'resume'].includes(job?.name)) return;
    interrupted(job.data).catch((err) => logger.warn(`Interrupted run ${job.data.executionId} not marked: ${err.message}`));
  });
  queue.process('resume', 2, (job) => resumeAutomation(job.data));
}

module.exports = (queue) => {
  processRuns(queue);
  queue.process('approval-expire', (job) => approvals.expire(job.data.approvalId));
  // Ticks are timed so a schedule that stops firing raises job.stalled.
  queue.process('scheduled', (job) => runStats.track(scheduleService.runStatsJob(job.data.scheduleId), {}, () => scheduleService.fire(job.data.scheduleId)));
};
module.exports.processRuns = processRuns;
module.exports.runAutomation = runAutomation;
module.exports.interrupted = interrupted;
module.exports.resumeAutomation = resumeAutomation;
