/**
 * User Approval steps (ROADMAP item 25 phase 4): a run that reaches one
 * pauses (Execution status `waiting`) until an operator or admin approves or
 * rejects it, or the wait runs out; then it goes on from where it stopped.
 *
 *   request()  the engine returned `waiting`: one AutomationApproval row per
 *              waiting step (kept if it exists), the run's state on every
 *              row, an expiry job, the optional channel notice, a socket
 *              event `automation:approval` { event: 'requested' }
 *   decide()   a person's decision (role checked against the step's
 *              minRole); the first one wins; audited; queues the resume
 *   expire()   the expiry job: an undecided step counts as `expired`
 *   sweep()    at start and every few minutes: expires what a lost expiry job
 *              left open, resumes a run whose decision was saved but whose
 *              resume job was lost (Redis down), and fails one that waits for
 *              nothing (a crash between pausing and recording the question)
 *   resumeInputs() what the 'resume' job needs: the graph as it ran, the
 *              engine state, and every decision so far
 *
 * The state (and the graph snapshot inside it) never leaves this module:
 * the snapshot can hold encrypted HTTP header values.
 */

const { getPrisma } = require('../../config/database');
const audit = require('../audit.service');
const logger = require('../../utils/logger');
const { ROLE_RANK } = require('../../constants/ai');
const { queueFor } = require('./runs');
const { mayReadConfig, readConfig, HIDDEN_QUESTION } = require('./run-privacy');

const RESUME_JOB_OPTIONS = { attempts: 1, removeOnComplete: 100, removeOnFail: 100 };
const SWEEP_MS = 5 * 60 * 1000;
const INTERRUPTED = 'Interrupted: NetHelper stopped while this run was being paused for approval';
const DECIDED = ['approved', 'rejected', 'expired'];
// Steps a resumed run doesn't look at again (as engine.js).
const FINISHED = new Set(['ok', 'failed', 'held', 'disabled']);

const PUBLIC_SELECT = {
  id: true,
  executionId: true,
  automationId: true,
  nodeId: true,
  label: true,
  message: true,
  minRole: true,
  status: true,
  requestedAt: true,
  expiresAt: true,
  decidedAt: true,
  note: true,
  decidedBy: { select: { id: true, name: true } },
  automation: { select: { id: true, name: true } },
  execution: { select: { id: true, trigger: true, device: { select: { id: true, name: true } } } },
};

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function emit(event, payload) {
  try {
    require('../../websocket/socket.handler').getIO().emit(event, payload);
  } catch {
    // Socket.io not initialised (tests).
  }
}

const queue = (name = 'automation') => require('../../config/bull').getQueue(name);

/** Where the run is shown in NetHelper, or '' when the app URL isn't known. */
function runLink(executionId) {
  const { appBaseUrl } = require('../notification.service');
  const base = appBaseUrl();
  return base ? `${base}/automations/executions?execution=${encodeURIComponent(executionId)}` : '';
}

/**
 * Queue a job without holding up the caller: what it does is already saved,
 * and with Redis down add() can fail or not return. sweep() makes up for it.
 */
function enqueue(name, data, options, queueName = async () => 'automation') {
  Promise.resolve()
    .then(queueName)
    .then((on) => queue(on).add(name, data, options))
    .catch((error) => logger.warn('Approval job not queued; the next sweep picks it up', { job: name, ...data, error: error.message }));
}

/** The queue a paused run goes on in: the AI one only while it has AI steps left. */
async function resumeQueue(executionId) {
  const row = await getPrisma().automationApproval.findFirst({ where: { executionId }, select: { state: true } });
  const finished = (row?.state?.results || []).filter((r) => FINISHED.has(r.status)).map((r) => r.nodeId);
  return queueFor(row?.state?.elements, new Set(finished));
}

const queueResume = (executionId) => enqueue('resume', { executionId }, RESUME_JOB_OPTIONS, () => resumeQueue(executionId));

/** Tell the step's channel, best effort: a failed notice never fails the run. */
async function notify(row, request, automation, device) {
  if (!request.channelId) return;
  const link = runLink(row.executionId);
  const subject = `Approval needed: ${automation.name}${device ? ` (${device.name})` : ''}`;
  const until = row.expiresAt.toISOString();
  const text = `${row.message}\n\nWho may decide: ${row.minRole === 'admin' ? 'an admin' : 'an operator or admin'}, until ${until}.${link ? `\n${link}` : ''}`;
  try {
    await require('../notification-channel.service').sendMessage(request.channelId, {
      subject,
      text,
      payload: {
        event: 'automation.approval-requested',
        text: `${subject}\n${text}`,
        automation: { id: automation.id, name: automation.name },
        device: device ? { id: device.id, name: device.name } : null,
        approval: { id: row.id, message: row.message, minRole: row.minRole, expiresAt: until },
        url: link || null,
        sentAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.warn('Approval notice not sent', { approvalId: row.id, error: error.message });
  }
}

/**
 * The engine paused the run. Records each waiting step (a step already
 * recorded keeps its row and its expiry), and the state to go on from.
 * @param {{ execution: { id }, automation: { id, name, elements }, device?, alertId?, configChange?, result }} input
 *   result: engine.run()'s answer with status 'waiting'
 */
async function request({ execution, automation, device, alertId, configChange, result }) {
  const prisma = getPrisma();
  const state = {
    ...result.state,
    alertId: alertId || null,
    configChange: configChange || null,
    elements: automation.elements,
  };
  // First, before any notice goes out: a decision on another step of this run
  // must go on from here, not repeat what this pass did.
  await prisma.automationApproval.updateMany({ where: { executionId: execution.id }, data: { state } });
  let alreadyDecided = false;
  for (const step of result.waiting) {
    const existing = await prisma.automationApproval.findUnique({
      where: { executionId_nodeId: { executionId: execution.id, nodeId: step.nodeId } },
      select: { id: true, status: true },
    });
    if (existing) {
      // Decided while the resumed pass was running: go on again.
      if (DECIDED.includes(existing.status)) alreadyDecided = true;
      continue;
    }
    const expiresAt = new Date(Date.now() + step.timeoutMinutes * 60 * 1000);
    const row = await prisma.automationApproval.create({
      data: {
        executionId: execution.id,
        automationId: automation.id,
        nodeId: step.nodeId,
        label: step.label,
        message: step.message,
        minRole: step.minRole,
        expiresAt,
        state,
      },
    });
    enqueue('approval-expire', { approvalId: row.id }, {
      delay: Math.max(0, expiresAt - Date.now()), jobId: `approval-expire:${row.id}`, attempts: 1, removeOnComplete: true, removeOnFail: 100,
    });
    await notify(row, step, automation, device);
    emit('automation:approval', { event: 'requested', approval: await getForEveryone(row.id) });
  }
  if (alreadyDecided) queueResume(execution.id);
}

async function getPublic(id) {
  return getPrisma().automationApproval.findUnique({ where: { id }, select: PUBLIC_SELECT });
}

/** A question that draws on config data, without its text (run-privacy.js). Takes and drops `state`. */
function withoutConfig({ state, ...row }) {
  return readConfig(state?.results) ? { ...row, message: HIDDEN_QUESTION, note: null } : row;
}

/** The approval as every signed-in user may see it (the socket events). */
async function getForEveryone(id) {
  return withoutConfig(await getPrisma().automationApproval.findUnique({ where: { id }, select: { ...PUBLIC_SELECT, state: true } }));
}

/** Approvals for the UI as `user` may see them, newest first. */
async function list({ status, executionId, automationId, limit = 50 } = {}, user = null) {
  const full = mayReadConfig(user?.role);
  const rows = await getPrisma().automationApproval.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(executionId ? { executionId } : {}),
      ...(automationId ? { automationId } : {}),
    },
    orderBy: { requestedAt: 'desc' },
    take: Math.min(Math.max(Number(limit) || 50, 1), 200),
    select: full ? PUBLIC_SELECT : { ...PUBLIC_SELECT, state: true },
  });
  return full ? rows : rows.map(withoutConfig);
}

/** Whether `user` may decide an approval that needs `minRole`. */
const mayDecide = (user, minRole) => (ROLE_RANK[user?.role] ?? -1) >= (ROLE_RANK[minRole] ?? ROLE_RANK.admin);

/**
 * Approve or reject. Throws 404 (no such approval), 403 (the step needs an
 * admin), 409 (already decided, expired or cancelled).
 */
async function decide(id, { decision, user, note }) {
  if (!['approved', 'rejected'].includes(decision)) throw httpError(400, 'decision must be approved or rejected');
  const prisma = getPrisma();
  const row = await prisma.automationApproval.findUnique({ where: { id }, select: { id: true, status: true, minRole: true, executionId: true, nodeId: true, automationId: true } });
  if (!row) throw httpError(404, 'Approval not found');
  if (!mayDecide(user, row.minRole)) throw httpError(403, 'This step needs an admin to decide');
  const cleanNote = note == null ? null : String(note).trim().slice(0, 1000) || null;
  const { count } = await prisma.automationApproval.updateMany({
    where: { id, status: 'pending' },
    data: { status: decision, decidedAt: new Date(), decidedById: user.id, note: cleanNote },
  });
  if (!count) throw httpError(409, `This approval is already ${row.status}`);
  await audit.record({
    action: 'automation.approval',
    entity: 'AutomationApproval',
    entityId: id,
    userId: user.id,
    changes: { decision, executionId: row.executionId, automationId: row.automationId, nodeId: row.nodeId, note: cleanNote },
  });
  emit('automation:approval', { event: 'decided', approval: await getForEveryone(id) });
  queueResume(row.executionId);
  return getPublic(id);
}

/** The wait ran out (the expiry job). An approval decided meanwhile is left alone. */
async function expire(approvalId) {
  const prisma = getPrisma();
  const { count } = await prisma.automationApproval.updateMany({
    where: { id: approvalId, status: 'pending', expiresAt: { lte: new Date(Date.now() + 1000) } },
    data: { status: 'expired', decidedAt: new Date() },
  });
  if (!count) return false;
  const approval = await getForEveryone(approvalId);
  emit('automation:approval', { event: 'decided', approval });
  queueResume(approval.executionId);
  return true;
}

/** Expire approvals whose expiry job was lost. Returns how many. */
async function expireOverdue() {
  const rows = await getPrisma().automationApproval.findMany({
    where: { status: 'pending', expiresAt: { lt: new Date(Date.now() - 60 * 1000) } },
    select: { id: true },
    take: 500,
  });
  let n = 0;
  for (const row of rows) if (await expire(row.id)) n += 1;
  return n;
}

// Runs that looked stuck at the last sweep. Only one that still does at the next
// is touched, since a run is briefly like that while it pauses or resumes.
let suspects = new Set();

/** Resume runs whose decision never reached them. Returns { resumed, failed }. */
async function recoverWaiting() {
  const prisma = getPrisma();
  const runs = await prisma.execution.findMany({
    where: { status: 'waiting' },
    select: { id: true, approvals: { select: { nodeId: true, status: true, state: true } } },
  });
  const seen = new Set();
  let resumed = 0;
  let failed = 0;
  for (const { id, approvals: rows } of runs) {
    // Decided, but the saved results still have the step waiting. A second
    // resume job for the same decision is harmless: the first claims the run.
    const undelivered = rows.some((r) => DECIDED.includes(r.status)
      && r.state?.results?.some((s) => s.nodeId === r.nodeId && s.status === 'waiting'));
    if (!undelivered && rows.some((r) => r.status === 'pending')) continue;
    seen.add(id);
    if (!suspects.has(id)) continue;
    if (undelivered) {
      queueResume(id);
      resumed += 1;
    } else {
      const { count } = await prisma.execution.updateMany({ where: { id, status: 'waiting' }, data: { status: 'failed', error: INTERRUPTED, completedAt: new Date() } });
      failed += count;
    }
  }
  suspects = seen;
  return { resumed, failed };
}

/** Never throws. */
async function sweep() {
  try {
    const expired = await expireOverdue();
    const { resumed, failed } = await recoverWaiting();
    if (expired || resumed || failed) logger.info(`approvals: ${expired} overdue expired, ${resumed} run(s) resumed, ${failed} interrupted run(s) failed`);
  } catch (error) {
    logger.warn('Approval sweep failed', { error: error.message });
  }
}

let timer = null;

function stop() {
  clearInterval(timer);
  timer = null;
}

/** Sweep now and every few minutes (server start). */
function start() {
  stop();
  timer = setInterval(sweep, SWEEP_MS);
  timer.unref?.();
  sweep();
}

/** A cancelled run: its open approvals are cancelled. */
async function cancelForExecution(executionId) {
  const { count } = await getPrisma().automationApproval.updateMany({
    where: { executionId, status: 'pending' },
    data: { status: 'cancelled', decidedAt: new Date() },
  });
  if (count) emit('automation:approval', { event: 'cancelled', executionId });
  return count;
}

/**
 * What the 'resume' job needs: { elements, state, decisions } or null when
 * the run has no recorded approvals. decisions: nodeId → { decision, by, at, note }.
 */
async function resumeInputs(executionId) {
  const rows = await getPrisma().automationApproval.findMany({
    where: { executionId },
    select: { nodeId: true, status: true, decidedAt: true, note: true, state: true, decidedBy: { select: { name: true } } },
  });
  if (!rows.length) return null;
  const { elements, alertId, configChange, ...state } = rows[0].state || {};
  const decisions = {};
  for (const row of rows) {
    if (!DECIDED.includes(row.status)) continue;
    decisions[row.nodeId] = {
      decision: row.status,
      by: row.decidedBy?.name ?? null,
      at: row.decidedAt,
      ...(row.note ? { note: row.note } : {}),
    };
  }
  return { elements, state, alertId, configChange, decisions, pending: rows.some((r) => r.status === 'pending') };
}

module.exports = {
  request,
  list,
  decide,
  expire,
  expireOverdue,
  recoverWaiting,
  sweep,
  start,
  stop,
  cancelForExecution,
  resumeInputs,
  mayDecide,
  runLink,
  RESUME_JOB_OPTIONS,
};
