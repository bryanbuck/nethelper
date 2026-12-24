/**
 * Phase 4b: actions an AI step may propose, and the Carry Out Proposals
 * step that runs them only behind a User Approval (services/ai/actions.js,
 * engine.js validateGates). Prisma, the alert service, backups, the port
 * read queue and the audit log are stand-ins.
 */

const mockDevices = [
  { id: 'd1', name: 'core-sw', type: 'switch', ipAddress: '10.0.0.1', groups: ['g1'] },
  { id: 'd2', name: 'edge-ap', type: 'access_point', ipAddress: '10.0.0.2', groups: ['g1'] },
  { id: 'd3', name: 'lab-sw', type: 'switch', ipAddress: '10.0.0.3', groups: [] },
  { id: 'd4', name: 'printer', type: 'endpoint', ipAddress: '10.0.0.4', groups: ['g1'] },
];
const mockAlerts = [
  { id: 'al1', title: 'core-sw offline', status: 'open', deviceId: 'd1' },
  { id: 'al2', title: 'lab-sw offline', status: 'open', deviceId: 'd3' },
  { id: 'al3', title: 'old one', status: 'acknowledged', deviceId: 'd1' },
];
const inWhere = (row, where = {}) => {
  if (where.AND) return where.AND.every((w) => inWhere(row, w));
  if (where.OR) return where.OR.some((w) => inWhere(row, w));
  return Object.entries(where).every(([k, v]) => {
    if (k === 'deviceGroups') return v.some.id.in.some((g) => row.groups.includes(g));
    if (v && typeof v === 'object') {
      if (v.in) return v.in.includes(row[k]);
      if ('equals' in v) return String(row[k] ?? '').toLowerCase() === String(v.equals).toLowerCase();
      return true;
    }
    return row[k] === v;
  });
};
const mockPrisma = {
  device: {
    findMany: jest.fn(async ({ where }) => mockDevices.filter((d) => inWhere(d, where))),
    findUnique: jest.fn(async ({ where }) => mockDevices.find((d) => d.id === where.id) || null),
  },
  alert: { findUnique: jest.fn(async ({ where }) => mockAlerts.find((a) => a.id === where.id) || null) },
  automation: { findUnique: jest.fn(async () => mockOwner.row) },
};
const mockOwner = { row: { userId: 'u1', createdBy: { id: 'u1', role: 'operator' } } };
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const mockAlertService = {
  acknowledge: jest.fn(async (ids) => ids.map((id) => ({ id, status: 'acknowledged' }))),
  raise: jest.fn(async () => ({ id: 'x' })),
  clear: jest.fn(),
};
jest.mock('../../src/services/alert.service', () => mockAlertService);
const mockBackup = { backupDeviceOutcome: jest.fn(async () => 'success') };
jest.mock('../../src/services/config-backup.service', () => mockBackup);
const mockReadNow = { queueReadNow: jest.fn(async () => ({ jobId: 'j1' })) };
jest.mock('../../src/services/ports/read-now', () => mockReadNow);
const mockAudit = { record: jest.fn(async () => {}) };
jest.mock('../../src/services/audit.service', () => mockAudit);
const mockAiConfig = { current: jest.fn(async () => ({ deviceScope: null })) };
jest.mock('../../src/services/ai/ai-config.service', () => mockAiConfig);

const actions = require('../../src/services/ai/actions');
const analyze = require('../../src/services/ai/analyze');
const { validate, run } = require('../../src/services/automation/engine');

const ctx = (extra = {}) => ({ automation: { id: 'a1', name: 'Fix it' }, device: { id: 'd1', name: 'core-sw' }, executionId: 'e1', ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  mockOwner.row = { userId: 'u1', createdBy: { id: 'u1', role: 'operator' } };
  mockAiConfig.current.mockResolvedValue({ deviceScope: null });
});

describe('proposals in the AI answer', () => {
  test('no proposals unless the step allows some; the schema lists only the allowed actions', () => {
    const plain = analyze.answerSchema({});
    expect(plain.properties.proposals).toBeUndefined();
    const schema = analyze.answerSchema({ proposals: ['backup'] });
    expect(schema.required).toContain('proposals');
    expect(schema.properties.proposals.items.properties.action.enum).toEqual(['backup']);
    expect(analyze.validateCommon({ outputKey: 'x', prompt: 'p', proposals: ['reboot'] })).toEqual(['unknown actions reboot']);
  });

  test('the answer keeps allowed actions only, at most three', () => {
    const data = {
      summary: 's',
      proposals: [
        { action: 'reboot', target: 'core-sw', reason: 'no' },
        { action: 'backup', target: 'core-sw', reason: ' changed ' },
        { action: 'backup', target: 'a', reason: '' }, { action: 'backup', target: 'b', reason: '' }, { action: 'backup', target: 'c', reason: '' },
      ],
    };
    const answer = analyze.normalizeAnswer(data, { proposals: ['backup'] });
    expect(answer.proposals).toHaveLength(3);
    expect(answer.proposals[0]).toEqual({ action: 'backup', target: 'core-sw', reason: 'changed' });
    expect(analyze.normalizeAnswer(data, {}).proposals).toBeUndefined();
  });

  test('targets resolve inside the scope, or are dropped with the reason', async () => {
    mockAiConfig.current.mockResolvedValue({ deviceScope: { groupIds: ['g1'] } });
    const raw = [
      { action: 'backup', target: '', reason: 'this run\'s device' },
      { action: 'backup', target: 'core-sw', reason: 'same again' },
      { action: 'backup', target: 'lab-sw', reason: 'outside the scope' },
      { action: 'read-ports', target: 'edge-ap', reason: 'not a switch' },
      { action: 'backup', target: 'printer', reason: 'watched' },
      { action: 'acknowledge-alert', target: '', reason: 'the trigger' },
      { action: 'acknowledge-alert', target: 'al2', reason: 'outside the scope' },
      { action: 'acknowledge-alert', target: 'al3', reason: 'already acknowledged' },
    ];
    const { proposals, dropped } = await actions.resolve(raw, ctx({ alert: { id: 'al1' } }), { deviceScope: { groupIds: ['g1'] } });
    expect(proposals).toEqual([
      { action: 'backup', deviceId: 'd1', targetName: 'core-sw', reason: 'this run\'s device' },
      { action: 'acknowledge-alert', alertId: 'al1', targetName: 'core-sw offline', reason: 'the trigger' },
    ]);
    expect(dropped.map((d) => d.why)).toEqual([
      expect.stringContaining('No device matches "lab-sw"'),
      'edge-ap is not a switch',
      'printer is a watched device',
      'no alert al2',
      'the alert "old one" is already acknowledged',
    ]);
  });

  test('later steps see the proposals as lines and a count', () => {
    const exposed = analyze.exposed({ summary: 's', proposals: [{ action: 'backup', deviceId: 'd1', targetName: 'core-sw', reason: 'it changed' }] });
    expect(exposed.proposals).toEqual(['Back up the configuration of core-sw now: it changed']);
    expect(exposed.proposalCount).toBe(1);
    expect(analyze.exposed({ summary: 's' }).proposalCount).toBe(0);
  });
});

describe('the approval gate (engine validate)', () => {
  const node = (id, type, subtype, config = {}, extra = {}) => ({ id, type, data: { label: id, [`${type}Type`]: subtype, config }, ...extra });
  const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}-${sourceHandle || ''}`, source, target, sourceHandle });
  const ai = node('ai', 'action', 'ai-analyze', { outputKey: 'triage', prompt: 'p', context: ['device'], proposals: ['backup'] });
  const approve = (config = {}) => node('ok', 'condition', 'user-approval', config);
  const carry = node('do', 'action', 'ai-carry-out', { step: 'triage' });
  const gateErrors = (elements) => validate(elements).errors.filter((e) => e.includes('User Approval'));

  test('allowed behind the approved output of an approval after the AI step', () => {
    expect(gateErrors([node('t', 'trigger', 'manual'), ai, approve(), carry, edge('t', 'ai'), edge('ai', 'ok'), edge('ok', 'do', 'true')])).toEqual([]);
  });

  test.each([
    ['on the not-approved output', [edge('t', 'ai'), edge('ai', 'ok'), edge('ok', 'do', 'false')], approve()],
    ['with a path around the approval', [edge('t', 'ai'), edge('ai', 'ok'), edge('ok', 'do', 'true'), edge('ai', 'do')], approve()],
    ['behind an approval before the AI step', [edge('t', 'ok'), edge('ok', 'ai', 'true'), edge('ai', 'do')], approve()],
    ['behind an approval set to continue on error', [edge('t', 'ai'), edge('ai', 'ok'), edge('ok', 'do', 'true')], approve({ continueOnError: true })],
  ])('refused %s', (_, edges, gate) => {
    expect(gateErrors([node('t', 'trigger', 'manual'), ai, gate, carry, ...edges])).toEqual([
      '"do" must come after the approved output of a User Approval step that follows "ai", on every path',
    ]);
  });

  test('refused behind a disabled approval', () => {
    const disabled = { ...approve(), data: { ...approve().data, enabled: false } };
    const errors = validate([node('t', 'trigger', 'manual'), ai, disabled, carry, edge('t', 'ai'), edge('ai', 'ok'), edge('ok', 'do', 'true')]).errors;
    expect(errors.some((e) => e.includes('must come after the approved output'))).toBe(true);
  });
});

describe('the approver\'s question', () => {
  const backup = { action: 'backup', deviceId: 'd1', targetName: 'core-sw', reason: 'it changed' };
  const ack = { action: 'acknowledge-alert', alertId: 'al1', targetName: 'core-sw offline', reason: 'known' };
  const BACKUP_LINE = 'Back up the configuration of core-sw now: it changed';

  test('lists what approving carries out, unless it already does', () => {
    expect(actions.withProposals('Go on?', [backup, ack, backup])).toBe(`Go on?\n\nApproving carries out:\n- ${BACKUP_LINE}\n- Acknowledge the alert "core-sw offline": known`);
    const already = `Do this?\n- ${BACKUP_LINE}`;
    expect(actions.withProposals(already, [backup])).toBe(already);
    expect(actions.withProposals('Go on?', [])).toBe('Go on?\n\nThe AI step proposed no actions.');
  });

  test('the engine adds them for a Carry Out Proposals step after the approval, only the actions it runs', async () => {
    const node = (id, type, subtype, config = {}) => ({ id, type, data: { label: id, [`${type}Type`]: subtype, config } });
    const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}`, source, target, sourceHandle });
    const graph = (carry) => [
      node('t', 'trigger', 'manual'), node('ai', 'action', 'ai-analyze', { outputKey: 'triage', prompt: 'p', context: ['device'], proposals: ['backup', 'acknowledge-alert'] }),
      node('ok', 'condition', 'user-approval', { message: 'Go on?' }), carry,
      edge('t', 'ai'), edge('ai', 'ok'), edge('ok', 'do', 'true'),
    ];
    jest.spyOn(analyze, 'run').mockResolvedValue({ summary: 's', proposals: [backup, ack], ai: {} });
    const ask = async (carry) => (await run({ id: 'a1', name: 'x', elements: graph(carry) }, { device: { id: 'd1', name: 'core-sw' } }));
    const limited = await ask(node('do', 'action', 'ai-carry-out', { step: 'triage', actions: ['backup'] }));
    expect(limited.waiting[0].message).toBe(`Go on?\n\nApproving carries out:\n- ${BACKUP_LINE}`);
    expect(limited.results.find((r) => r.nodeId === 'ok').reason).toBe(limited.waiting[0].message);
    const other = await ask(node('do', 'action', 'raise-alert', { key: 'x', title: 'x' }));
    expect(other.waiting[0].message).toBe('Go on?');
    analyze.run.mockRestore();
  });
});

describe('Carry Out Proposals', () => {
  const approved = { ok: { decision: 'approved', by: 'Ana' } };
  const steps = (list) => ({ triage: { actions: list } });
  const backup = { action: 'backup', deviceId: 'd1', targetName: 'core-sw', reason: 'r' };
  const read = { action: 'read-ports', deviceId: 'd3', targetName: 'lab-sw', reason: 'r' };
  const ack = { action: 'acknowledge-alert', alertId: 'al1', targetName: 'core-sw offline', reason: 'r' };

  test('refuses without an approval in the run', async () => {
    await expect(actions.carryOut(ctx({ steps: steps([backup]) }), { step: 'triage' }, { nodeId: 'do' })).rejects.toThrow('No User Approval');
    await expect(actions.carryOut(ctx({ steps: steps([backup]), decisions: { ok: { decision: 'rejected' } } }), { step: 'triage' }, { nodeId: 'do' })).rejects.toThrow('No User Approval');
  });

  test('runs each approved proposal, audited with who approved', async () => {
    const result = await actions.carryOut(ctx({ steps: steps([backup, read, ack]), decisions: approved }), { step: 'triage' }, { nodeId: 'do' });
    expect(result.done).toEqual([
      { action: 'backup', target: 'core-sw', ok: true, result: 'backed up' },
      { action: 'read-ports', target: 'lab-sw', ok: true, result: 'read queued' },
      { action: 'acknowledge-alert', target: 'core-sw offline', ok: true, result: 'acknowledged' },
    ]);
    expect(mockBackup.backupDeviceOutcome).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }), { trigger: 'automation' });
    expect(mockReadNow.queueReadNow).toHaveBeenCalledWith('d3');
    expect(mockAlertService.acknowledge).toHaveBeenCalledWith(['al1'], null, { automationId: 'a1' });
    expect(mockAudit.record).toHaveBeenCalledTimes(3);
    expect(mockAudit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'ai.action', userId: 'u1', changes: expect.objectContaining({ action: 'backup', ok: true, approvedBy: 'Ana' }) }));
  });

  test('only the actions the step allows; nothing proposed is a success', async () => {
    const result = await actions.carryOut(ctx({ steps: steps([backup, ack]), decisions: approved }), { step: 'triage', actions: ['acknowledge-alert'] }, { nodeId: 'do' });
    expect(result.done.map((d) => d.action)).toEqual(['acknowledge-alert']);
    expect(mockBackup.backupDeviceOutcome).not.toHaveBeenCalled();
    expect(await actions.carryOut(ctx({ steps: steps([]), decisions: approved }), { step: 'triage' }, { nodeId: 'do' })).toEqual({ done: [], note: 'nothing to carry out' });
  });

  test('checked again when it runs: the owner\'s role and the scope', async () => {
    mockOwner.row = { userId: 'u1', createdBy: { id: 'u1', role: 'viewer' } };
    await expect(actions.carryOut(ctx({ steps: steps([backup]), decisions: approved }), { step: 'triage' }, { nodeId: 'do' })).rejects.toThrow('no longer an operator');

    mockOwner.row = { userId: 'u1', createdBy: { id: 'u1', role: 'admin' } };
    mockAiConfig.current.mockResolvedValue({ deviceScope: { groupIds: ['g1'] } });
    await expect(actions.carryOut(ctx({ steps: steps([backup, read]), decisions: approved }), { step: 'triage' }, { nodeId: 'do' }))
      .rejects.toThrow('1 of 2 failed: Read the connected devices of lab-sw now (outside the devices Settings → AI allows)');
    expect(mockBackup.backupDeviceOutcome).toHaveBeenCalledTimes(1);
    expect(mockReadNow.queueReadNow).not.toHaveBeenCalled();
  });

  test('a failed action fails the step after the others ran', async () => {
    mockBackup.backupDeviceOutcome.mockResolvedValueOnce('unsupported');
    await expect(actions.carryOut(ctx({ steps: steps([backup, ack]), decisions: approved }), { step: 'triage' }, { nodeId: 'do' }))
      .rejects.toThrow('1 of 2 failed: Back up the configuration of core-sw now (this platform has no per-device configuration to back up)');
    expect(mockAlertService.acknowledge).toHaveBeenCalled();
  });
});
