/**
 * Actions an AI step may propose, and the step that carries them out
 * (ROADMAP item 25 phase 4b, MULTI_VENDOR_ROADMAP.md §8j).
 *
 * The model informs, the graph decides, and a person approves:
 *
 * 1. An AI Analyze or AI Investigate step whose `proposals` lists some of
 *    AI_ACTIONS may answer with up to MAX_PROPOSALS of them, each naming a
 *    target (a device, or an alert by id) and a reason.
 * 2. resolve() turns each into a concrete target inside the device scope
 *    Settings → AI grants, or drops it with the reason (run history shows
 *    both). Nothing runs here.
 * 3. A User Approval step shows them ({{steps.<name>.proposals}}).
 * 4. A Carry Out Proposals step (`action:ai-carry-out`) runs them. The
 *    engine refuses to save a workflow where that step can be reached
 *    without passing an enabled User Approval's approved output after the
 *    AI step (engine.js validateGates), and the step itself checks that the
 *    run holds an approval before it acts. Each action is checked again
 *    (scope, the automation owner still an operator) and audited.
 *
 * Every action is something an operator can do by hand in NetHelper;
 * nothing writes to a device or a cloud.
 */

const { AI_ACTIONS, ROLE_RANK } = require('../../constants/ai');
const { getPrisma } = require('../../config/database');
const { isNetworkGear } = require('../../utils/device-platform');

const ACTIONS = AI_ACTIONS.ACTIONS;
const ACTION_KEYS = Object.keys(ACTIONS);

/** The actions a step allows (its `proposals` config), known ones only. */
const allowedOf = (config) => (Array.isArray(config.proposals) ? config.proposals.filter((a) => ACTIONS[a]) : []);

/** Config check for an AI step's `proposals` (analyze.js validateCommon). */
function validateProposals(config) {
  if (config.proposals == null) return [];
  if (!Array.isArray(config.proposals)) return ['proposals must be a list of actions'];
  const unknown = config.proposals.filter((a) => !ACTIONS[a]);
  if (unknown.length) return [`unknown actions ${unknown.join(', ')}`];
  return [];
}

/** The answer schema's `proposals` property, or null when the step allows none. */
function schemaProperty(config) {
  const allowed = allowedOf(config);
  if (!allowed.length) return null;
  return {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: allowed },
        target: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['action', 'target', 'reason'],
      additionalProperties: false,
    },
  };
}

/** What the model is told about proposals; empty when the step allows none. */
function promptLines(config) {
  const allowed = allowedOf(config);
  if (!allowed.length) return [];
  const targets = {
    alert: 'the alert\'s id (empty = the alert that started this run)',
    device: 'the device\'s name, id or IP address (empty = this run\'s device)',
  };
  return [
    `- proposals: at most ${AI_ACTIONS.MAX_PROPOSALS} actions NetHelper could take next, only when the data clearly supports them; an empty list is a good answer.`,
    '  A person reviews each proposal before anything happens. Allowed actions:',
    ...allowed.map((a) => `  - ${a}: ${ACTIONS[a].title.toLowerCase()}; target = ${targets[ACTIONS[a].target]}`),
    '  reason: one sentence with the evidence.',
  ];
}

/** The model's proposals, checked against the step's list (no lookups yet). */
function normalizeRaw(data, config) {
  const allowed = allowedOf(config);
  if (!allowed.length || !Array.isArray(data?.proposals)) return [];
  return data.proposals
    .filter((p) => p && allowed.includes(p.action))
    .slice(0, AI_ACTIONS.MAX_PROPOSALS)
    .map((p) => ({
      action: p.action,
      target: String(p.target ?? '').trim().slice(0, AI_ACTIONS.MAX_TARGET_CHARS),
      reason: String(p.reason ?? '').trim().slice(0, AI_ACTIONS.MAX_REASON_CHARS),
    }));
}

const DEVICE_SELECT = { id: true, name: true, type: true, ipAddress: true };

/** A device target inside the scope: '' = this run's device. Throws with the reason. */
async function deviceTarget(ref, action, ctx, scope) {
  const { resolveDevice } = require('./tools/helpers');
  let device;
  if (!ref) {
    if (!ctx.device) throw new Error('no device named, and this run has none');
    if (!scope.all && !scope.has(ctx.device.id)) throw new Error('this run\'s device is outside the devices Settings → AI allows');
    device = await getPrisma().device.findUnique({ where: { id: ctx.device.id }, select: DEVICE_SELECT });
    if (!device) throw new Error('this run\'s device no longer exists');
  } else {
    device = await resolveDevice(ref, scope, { select: DEVICE_SELECT });
  }
  if (!isNetworkGear(device)) throw new Error(`${device.name} is a watched device`);
  if (action === 'read-ports' && device.type !== 'switch') throw new Error(`${device.name} is not a switch`);
  return { deviceId: device.id, targetName: device.name };
}

/** An open alert inside the scope: '' = the alert that started this run. */
async function alertTarget(ref, ctx, scope) {
  const id = ref || ctx.alert?.id;
  if (!id) throw new Error('no alert named, and this run was not started by one');
  const alert = await getPrisma().alert.findUnique({ where: { id }, select: { id: true, title: true, status: true, deviceId: true } });
  const visible = alert && (alert.deviceId ? scope.all || scope.has(alert.deviceId) : scope.all);
  if (!visible) throw new Error(`no alert ${id}`);
  if (alert.status !== 'open') throw new Error(`the alert "${alert.title}" is already ${alert.status}`);
  return { alertId: alert.id, targetName: alert.title };
}

async function targetOf(proposal, ctx, scope) {
  return ACTIONS[proposal.action].target === 'alert'
    ? alertTarget(proposal.target, ctx, scope)
    : deviceTarget(proposal.target, proposal.action, ctx, scope);
}

/**
 * Turn the model's proposals into concrete, in-scope targets.
 * @returns {{ proposals: Object[], dropped: Object[] }}
 */
async function resolve(raw, ctx, providerConfig) {
  const proposals = [];
  const dropped = [];
  if (!raw.length) return { proposals, dropped };
  const { resolveScope } = require('./tools/registry');
  const scope = await resolveScope(providerConfig.deviceScope);
  const seen = new Set();
  for (const p of raw) {
    try {
      const target = await targetOf(p, ctx, scope);
      const key = `${p.action}:${target.deviceId || target.alertId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      proposals.push({ action: p.action, ...target, reason: p.reason });
    } catch (error) {
      dropped.push({ action: p.action, target: p.target, why: error.message });
    }
  }
  return { proposals, dropped };
}

/** One proposal as a line for a person: "Back up sw1 now: the reason". */
function proposalText(p) {
  const what = {
    'acknowledge-alert': `Acknowledge the alert "${p.targetName}"`,
    'read-ports': `Read the connected devices of ${p.targetName} now`,
    backup: `Back up the configuration of ${p.targetName} now`,
  }[p.action] || `${p.action} ${p.targetName}`;
  return p.reason ? `${what}: ${p.reason}` : what;
}

/** What the AI step adds to ctx.steps (analyze.js exposed). */
function exposed(result) {
  const list = result.proposals || [];
  return { proposals: list.map(proposalText), proposalCount: list.length, actions: list };
}

/** The proposals of `answer` a Carry Out Proposals step with this config runs. */
function selected(answer, config) {
  const only = Array.isArray(config.actions) && config.actions.length ? config.actions : ACTION_KEYS;
  return (answer?.actions || []).filter((p) => only.includes(p.action));
}

/**
 * The approver's question, with what approving will carry out listed under it
 * unless the question already does.
 * @param {string} message
 * @param {Object[]} proposals  every selected() proposal behind this approval
 */
function withProposals(message, proposals) {
  const lines = [...new Set(proposals.map(proposalText))];
  if (!lines.length) return `${message}\n\nThe AI step proposed no actions.`;
  if (lines.every((l) => message.includes(l))) return message;
  return `${message}\n\nApproving carries out:\n${lines.map((l) => `- ${l}`).join('\n')}`;
}

/** Config check for a Carry Out Proposals step. */
function validateCarryOut(config) {
  const errors = [];
  if (!String(config.step ?? '').trim()) errors.push('pick the AI step whose proposals to carry out');
  if (config.actions != null) {
    if (!Array.isArray(config.actions)) errors.push('actions must be a list');
    else {
      const unknown = config.actions.filter((a) => !ACTIONS[a]);
      if (unknown.length) errors.push(`unknown actions ${unknown.join(', ')}`);
    }
  }
  return errors;
}

async function perform(p, ctx) {
  switch (p.action) {
    case 'acknowledge-alert': {
      const alertService = require('../alert.service');
      const [alert] = await alertService.acknowledge([p.alertId], null, { automationId: ctx.automation.id });
      if (!alert) throw new Error('the alert no longer exists');
      return alert.status === 'acknowledged' ? 'acknowledged' : `left ${alert.status}`;
    }
    case 'read-ports': {
      const { queueReadNow } = require('../ports/read-now');
      await queueReadNow(p.deviceId);
      return 'read queued';
    }
    case 'backup': {
      const configBackupService = require('../config-backup.service');
      const device = await getPrisma().device.findUnique({ where: { id: p.deviceId } });
      if (!device) throw new Error('the device no longer exists');
      const outcome = await configBackupService.backupDeviceOutcome(device, { trigger: 'automation' });
      if (outcome === 'unsupported') throw new Error('this platform has no per-device configuration to back up');
      if (outcome !== 'success') throw new Error('the backup failed (see Backups)');
      return 'backed up';
    }
    default:
      throw new Error(`unknown action ${p.action}`);
  }
}

/**
 * Run the approved proposals of an earlier AI step (`action:ai-carry-out`).
 * Each is checked again against the current Settings → AI scope and the
 * owner's current role, tried, and audited; the step fails when one fails.
 */
async function carryOut(ctx, config, { nodeId }) {
  const audit = require('../audit.service');
  const aiConfig = require('./ai-config.service');
  const { ownerOf } = require('./analyze');
  const { resolveScope } = require('./tools/registry');

  const approval = Object.values(ctx.decisions || {}).find((d) => d.decision === 'approved');
  if (!approval) throw new Error('No User Approval was given in this run');
  const answer = ctx.steps?.[config.step];
  if (!answer) throw new Error(`Step "${config.step}" has no answer in this run`);
  const list = selected(answer, config);
  if (!list.length) return { done: [], note: 'nothing to carry out' };

  const owner = await ownerOf(ctx.automation.id);
  if ((ROLE_RANK[owner?.role] ?? 0) < ROLE_RANK.operator) throw new Error('The automation\'s owner is no longer an operator or admin');
  const provider = await aiConfig.current();
  if (!provider) throw new Error('Settings → AI is not set up');
  const scope = await resolveScope(provider.deviceScope);

  const done = [];
  for (const p of list) {
    const entry = { action: p.action, target: p.targetName };
    try {
      const inScope = p.deviceId ? (scope.all || scope.has(p.deviceId)) : true;
      if (!inScope) throw new Error('outside the devices Settings → AI allows');
      if (p.alertId) await alertTarget(p.alertId, ctx, scope);
      entry.result = await perform(p, ctx);
      entry.ok = true;
    } catch (error) {
      entry.ok = false;
      entry.error = error.message;
    }
    done.push(entry);
    await audit.record({
      action: 'ai.action',
      entity: 'Automation',
      entityId: ctx.automation.id,
      userId: owner.id,
      changes: {
        executionId: ctx.executionId ?? null,
        nodeId,
        action: p.action,
        deviceId: p.deviceId ?? null,
        alertId: p.alertId ?? null,
        ok: entry.ok,
        ...(entry.error ? { error: entry.error } : {}),
        approvedBy: approval.by ?? null,
      },
    });
  }
  const failed = done.filter((d) => !d.ok);
  if (failed.length) {
    throw new Error(`${failed.length} of ${done.length} failed: ${failed.map((d) => `${proposalText({ action: d.action, targetName: d.target })} (${d.error})`).join('; ')}`);
  }
  return { done };
}

module.exports = {
  ACTION_KEYS,
  allowedOf,
  validateProposals,
  schemaProperty,
  promptLines,
  normalizeRaw,
  resolve,
  proposalText,
  exposed,
  selected,
  withProposals,
  validateCarryOut,
  carryOut,
};
