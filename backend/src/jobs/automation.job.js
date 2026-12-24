/**
 * Runs one automation for one device (or none) through the graph engine
 * (services/automation/engine.js).
 *
 * Job 'run': { automationId, executionId?, deviceId?, alertId?, configChange?, trigger }.
 * Run Now and schedules create the Execution row up front (executionId);
 * alert-triggered runs create it here. A run cancelled while pending never
 * starts; one cancelled while running stops before its next step. One cut off
 * when NetHelper stopped is marked failed and never repeated.
 *
 * Job 'scheduled': { scheduleId }, a cron tick of an automation's Schedule
 * trigger (services/automation/schedule.service.js), which queues the runs.
 */

const { getPrisma } = require('../config/database');
const engine = require('../services/automation/engine');
const scheduleService = require('../services/automation/schedule.service');
const runStats = require('../services/run-stats');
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
async function interrupted({ automationId, executionId, deviceId = null, trigger }) {
  if (!executionId || active.has(executionId)) return;
  const prisma = getPrisma();
  const completedAt = new Date();
  const { count } = await prisma.execution.updateMany({
    where: { id: executionId, status: 'running' },
    data: { status: 'failed', error: INTERRUPTED, completedAt },
  });
  if (!count) return;
  const automation = await prisma.automation.findUnique({ where: { id: automationId }, select: { id: true, name: true } });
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
      await interrupted({ automationId, executionId, deviceId, trigger });
      return { executionId, status: 'failed' };
    }
  }

  const startedAt = new Date();
  const execution = executionId
    ? await prisma.execution.update({ where: { id: executionId }, data: { status: 'running', startedAt } })
    : await prisma.execution.create({
      data: { automationId, deviceId: device?.id || null, status: 'running', startedAt, trigger },
    });
  active.add(execution.id);
  if (!executionId && onCreated) {
    await onCreated(execution.id).catch((err) => logger.warn(`Automation run ${execution.id}: job not updated: ${err.message}`));
  }
  const shouldStop = async () => {
    const row = await prisma.execution.findUnique({ where: { id: execution.id }, select: { status: true } });
    return row?.status === 'cancelled';
  };
  const summary = { id: automation.id, name: automation.name };
  emit('automation:started', { executionId: execution.id, automationId, automation: summary, deviceId: device?.id || null, trigger });

  let status = 'failed';
  let output = null;
  let error = null;
  try {
    if (!automation.enabled) throw new Error('The automation is disabled');
    if (alertId && !alert) throw new Error('The alert that triggered this run no longer exists');
    const result = await engine.run(automation, { device, alert, configChange, executionId: execution.id, shouldStop });
    status = result.status;
    output = { trigger, results: result.results };
    if (status === 'failed') error = result.results.filter((r) => r.status === 'failed').map((r) => `${r.label}: ${r.error}`).join('; ');
  } catch (err) {
    error = err.message;
    output = { trigger, results: [] };
  }

  const completedAt = new Date();
  const duration = completedAt - startedAt;
  try {
    await prisma.execution.update({
      where: { id: execution.id },
      data: { status, completedAt, duration, output, error },
    });
  } finally {
    active.delete(execution.id);
  }
  await prisma.automation.update({ where: { id: automationId }, data: { lastRun: completedAt } });
  emit('automation:completed', { executionId: execution.id, automationId, automation: summary, deviceId: device?.id || null, status, output, error, duration, trigger });
  logger.info('Automation run finished', { automationId, executionId: execution.id, status, trigger });
  return { executionId: execution.id, status };
}

module.exports = (queue) => {
  queue.process('run', 2, (job) => runAutomation(job.data, (executionId) => job.update({ ...job.data, executionId })));
  queue.on('failed', (job) => {
    if (job?.name !== 'run') return;
    interrupted(job.data).catch((err) => logger.warn(`Interrupted run ${job.data.executionId} not marked: ${err.message}`));
  });
  // Ticks are timed so a schedule that stops firing raises job.stalled.
  queue.process('scheduled', (job) => runStats.track(scheduleService.runStatsJob(job.data.scheduleId), {}, () => scheduleService.fire(job.data.scheduleId)));
};
module.exports.runAutomation = runAutomation;
module.exports.interrupted = interrupted;
