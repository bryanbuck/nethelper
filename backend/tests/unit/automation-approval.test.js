/**
 * User Approval steps (ROADMAP item 25 phase 4): the engine pauses a run at
 * the step and goes on from its state with the decision; approvals.js
 * records, decides and expires; the automation job pauses and resumes the
 * Execution with the graph as it ran.
 *
 * Prisma is an in-memory stand-in for the three tables involved; the Bull
 * queue records the jobs it is given.
 */

const mockAlerts = {
  raise: jest.fn(async (rule, payload) => ({ id: 'al1', occurrences: 1, rule, ...payload })),
  clear: jest.fn(async () => null),
  acknowledge: jest.fn(async () => []),
};
jest.mock('../../src/services/alert.service', () => mockAlerts);

const mockAudit = { record: jest.fn(async () => {}) };
jest.mock('../../src/services/audit.service', () => mockAudit);

const mockSend = jest.fn(async () => ({ name: 'ops', type: 'webhook' }));
jest.mock('../../src/services/notification-channel.service', () => ({ sendMessage: (...a) => mockSend(...a) }));

const mockQueue = { add: jest.fn(async () => ({})) };
const mockGetQueue = jest.fn(() => mockQueue);
jest.mock('../../src/config/bull', () => ({ getQueue: (...a) => mockGetQueue(...a) }));

// --- a small in-memory Prisma -------------------------------------------
const mockDb = { approvals: [], executions: [], automations: [] };
const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('lte' in v) return row[k] <= v.lte;
    if ('lt' in v) return row[k] < v.lt;
    return true;
  }
  return row[k] === v;
});
const pick = (row) => row && {
  ...row,
  decidedBy: row.decidedById ? { id: row.decidedById, name: `User ${row.decidedById}` } : null,
  automation: { id: row.automationId, name: 'Fix it' },
  execution: { id: row.executionId, trigger: 'manual', device: null },
};
// Like Prisma: only the selected fields come back (pick() fills the relations).
const mockSelect = (row, select) => (row && select ? Object.fromEntries(Object.keys(select).filter((k) => k in row).map((k) => [k, row[k]])) : row);
let mockSeq = 0;
const mockPrisma = {
  automationApproval: {
    findUnique: jest.fn(async ({ where, select }) => mockSelect(pick(where.id
      ? mockDb.approvals.find((r) => r.id === where.id)
      : mockDb.approvals.find((r) => r.executionId === where.executionId_nodeId.executionId && r.nodeId === where.executionId_nodeId.nodeId)), select)),
    findMany: jest.fn(async ({ where = {}, select } = {}) => mockDb.approvals.filter((r) => matches(r, where)).map((r) => mockSelect(pick(r), select))),
    findFirst: jest.fn(async ({ where, select }) => mockSelect(mockDb.approvals.find((r) => matches(r, where)), select) || null),
    create: jest.fn(async ({ data }) => {
      mockSeq += 1;
      const row = { id: `ap${mockSeq}`, status: 'pending', minRole: 'operator', requestedAt: new Date(), decidedAt: null, decidedById: null, note: null, ...data };
      mockDb.approvals.push(row);
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      const rows = mockDb.approvals.filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
  },
  execution: {
    findMany: jest.fn(async ({ where }) => mockDb.executions.filter((r) => matches(r, where))
      .map((r) => ({ id: r.id, approvals: mockDb.approvals.filter((a) => a.executionId === r.id) }))),
    findUnique: jest.fn(async ({ where }) => mockDb.executions.find((r) => r.id === where.id) || null),
    update: jest.fn(async ({ where, data }) => Object.assign(mockDb.executions.find((r) => r.id === where.id), data)),
    updateMany: jest.fn(async ({ where, data }) => {
      const rows = mockDb.executions.filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
    create: jest.fn(),
  },
  automation: {
    findUnique: jest.fn(async ({ where }) => mockDb.automations.find((r) => r.id === where.id) || null),
    update: jest.fn(async () => ({})),
  },
  device: { findUnique: jest.fn(async ({ where }) => ({ id: where.id, name: 'sw1', vendor: 'aruba', platform: 'aos-cx' })) },
  alert: { findUnique: jest.fn(async () => null) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const { run, validate } = require('../../src/services/automation/engine');
const approvals = require('../../src/services/automation/approvals');
const { runAutomation, resumeAutomation } = require('../../src/jobs/automation.job');

const node = (id, type, subtype, config = {}) => ({ id, type, data: { label: id, [`${type}Type`]: subtype, config } });
const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}-${sourceHandle || ''}`, source, target, sourceHandle });
const raise = (id, title) => node(id, 'action', 'raise-alert', { key: id, title });

// trigger → before → approve ─true→ yes
//                            └false→ no
// trigger → side (a branch that doesn't wait)
const elements = [
  node('t', 'trigger', 'manual'),
  raise('before', 'before'),
  node('approve', 'condition', 'user-approval', { message: 'Restart {{device.name}}?', minRole: 'operator', timeoutMinutes: 60, channelId: 'ch1' }),
  raise('yes', 'approved'),
  raise('no', 'not approved'),
  raise('side', 'side'),
  edge('t', 'before'), edge('before', 'approve'), edge('approve', 'yes', 'true'), edge('approve', 'no', 'false'), edge('t', 'side'),
];
const device = { id: 'd1', name: 'sw1', vendor: 'aruba', platform: 'aos-cx' };

beforeEach(() => {
  jest.clearAllMocks();
  mockDb.approvals = [];
  mockDb.executions = [];
  mockDb.automations = [];
  mockSeq = 0;
});

describe('engine: User Approval', () => {
  test('the run pauses at the step, other branches go on, and the state carries what ran', async () => {
    const result = await run({ id: 'a1', name: 'Fix it', elements }, { device });
    expect(result.status).toBe('waiting');
    const byId = Object.fromEntries(result.results.map((r) => [r.nodeId, r.status]));
    expect(byId).toEqual({ t: 'ok', before: 'ok', approve: 'waiting', yes: 'skipped', no: 'skipped', side: 'ok' });
    expect(result.waiting).toEqual([{ nodeId: 'approve', label: 'approve', message: 'Restart sw1?', minRole: 'operator', timeoutMinutes: 60, channelId: 'ch1' }]);
    expect(result.state.taken).toEqual(expect.arrayContaining(['t-before-', 'before-approve-', 't-side-']));
    expect(mockAlerts.raise).toHaveBeenCalledTimes(2);
  });

  test('resumed with a decision: finished steps keep their results, the decision takes its branch', async () => {
    const paused = await run({ id: 'a1', name: 'Fix it', elements }, { device });
    mockAlerts.raise.mockClear();
    const decision = { decision: 'approved', by: 'Ana', at: new Date('2026-12-10T10:00:00Z'), note: 'go' };
    const approved = await run({ id: 'a1', name: 'Fix it', elements }, { device }, { resume: paused.state, decisions: { approve: decision } });
    expect(approved.status).toBe('success');
    const step = approved.results.find((r) => r.nodeId === 'approve');
    expect(step).toMatchObject({ status: 'ok', result: 'true', detail: decision });
    expect(approved.results.find((r) => r.nodeId === 'yes').status).toBe('ok');
    expect(approved.results.find((r) => r.nodeId === 'no').status).toBe('skipped');
    // Only the approved branch ran now: "before" and "side" are not repeated.
    expect(mockAlerts.raise).toHaveBeenCalledTimes(1);
    expect(mockAlerts.raise.mock.calls[0][1].title).toBe('approved');

    mockAlerts.raise.mockClear();
    const expired = await run({ id: 'a1', name: 'Fix it', elements }, { device }, { resume: paused.state, decisions: { approve: { decision: 'expired' } } });
    expect(expired.results.find((r) => r.nodeId === 'approve').result).toBe('false');
    expect(mockAlerts.raise.mock.calls[0][1].title).toBe('not approved');
  });

  test('validate: role, wait and message', () => {
    const withConfig = (config) => [node('t', 'trigger', 'manual'), node('a', 'condition', 'user-approval', config), edge('t', 'a')];
    expect(validate(withConfig({})).errors).toEqual([]);
    expect(validate(withConfig({ minRole: 'viewer', timeoutMinutes: 5, message: 'x'.repeat(1001) })).errors).toEqual([
      '"a": minRole must be one of operator, admin',
      '"a": the wait must be 15 to 10080 minutes',
      '"a": the message is longer than 1000 characters',
    ]);
  });
});

describe('approvals service', () => {
  const pending = (extra = {}) => ({
    id: 'ap1', executionId: 'e1', automationId: 'a1', nodeId: 'approve', label: 'approve', message: 'm', minRole: 'operator',
    status: 'pending', requestedAt: new Date(), expiresAt: new Date(Date.now() + 3600e3), decidedAt: null, decidedById: null, note: null,
    state: { steps: {}, taken: [], results: [], elements: [] },
    ...extra,
  });

  test('decide: the role, the first decision wins, audited, the run resumed', async () => {
    mockDb.approvals.push(pending({ minRole: 'admin' }));
    await expect(approvals.decide('ap1', { decision: 'approved', user: { id: 'u1', role: 'operator' } })).rejects.toMatchObject({ status: 403 });
    const approval = await approvals.decide('ap1', { decision: 'approved', user: { id: 'u2', role: 'admin' }, note: '  ok  ' });
    expect(approval).toMatchObject({ status: 'approved', decidedBy: { id: 'u2' }, note: 'ok' });
    expect(approval).not.toHaveProperty('state');
    expect(mockAudit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'automation.approval', entityId: 'ap1', userId: 'u2', changes: expect.objectContaining({ decision: 'approved' }) }));
    expect(mockQueue.add).toHaveBeenCalledWith('resume', { executionId: 'e1' }, expect.any(Object));
    await expect(approvals.decide('ap1', { decision: 'rejected', user: { id: 'u2', role: 'admin' } })).rejects.toMatchObject({ status: 409 });
    await expect(approvals.decide('nope', { decision: 'rejected', user: { id: 'u2', role: 'admin' } })).rejects.toMatchObject({ status: 404 });
  });

  test('a run goes on in the queue for AI runs only while it has AI steps left', async () => {
    const ai = { id: 'ai', type: 'action', data: { actionType: 'ai-analyze', config: {} } };
    const results = (status) => [{ nodeId: 'ai', status }];
    for (const [id, status, expected] of [['ap1', 'ok', 'automation'], ['ap2', 'skipped', 'automationAi']]) {
      mockGetQueue.mockClear();
      mockDb.approvals = [pending({ id, state: { steps: {}, taken: [], results: results(status), elements: [ai] } })];
      await approvals.decide(id, { decision: 'approved', user: { id: 'u1', role: 'operator' } });
      await new Promise((r) => setImmediate(r));
      expect(mockGetQueue).toHaveBeenCalledWith(expected);
    }
  });

  test('expire only an undecided approval past its time; the sweep catches lost jobs', async () => {
    mockDb.approvals.push(pending({ expiresAt: new Date(Date.now() + 3600e3) }));
    expect(await approvals.expire('ap1')).toBe(false); // not due yet
    mockDb.approvals[0].expiresAt = new Date(Date.now() - 3600e3);
    expect(await approvals.expireOverdue()).toBe(1);
    expect(mockDb.approvals[0].status).toBe('expired');
    await new Promise((r) => setImmediate(r));
    expect(mockQueue.add).toHaveBeenCalledWith('resume', { executionId: 'e1' }, expect.any(Object));
    expect(await approvals.expire('ap1')).toBe(false); // already decided
  });

  test('resumeInputs: the graph as it ran, the state, every decision', async () => {
    mockDb.approvals.push(pending({ status: 'rejected', decidedById: 'u3', decidedAt: new Date('2026-12-10T10:00:00Z'), note: 'no', state: { steps: { x: 1 }, taken: ['e'], results: [], elements: ['g'], alertId: 'al9', configChange: null } }));
    expect(await approvals.resumeInputs('e1')).toEqual({
      elements: ['g'], state: { steps: { x: 1 }, taken: ['e'], results: [] }, alertId: 'al9', configChange: null,
      decisions: { approve: { decision: 'rejected', by: 'User u3', at: new Date('2026-12-10T10:00:00Z'), note: 'no' } },
      pending: false,
    });
  });
});

describe('automation job: pause and resume', () => {
  beforeEach(() => {
    mockDb.automations.push({ id: 'a1', name: 'Fix it', enabled: true, elements });
    mockDb.executions.push({ id: 'e1', automationId: 'a1', deviceId: 'd1', status: 'pending', trigger: 'manual' });
  });

  test('a run that reaches the step waits, records its approval, notifies, and goes on after the decision with the graph as it ran', async () => {
    const first = await runAutomation({ automationId: 'a1', executionId: 'e1', deviceId: 'd1', trigger: 'manual' });
    expect(first.status).toBe('waiting');
    expect(mockDb.executions[0]).toMatchObject({ status: 'waiting' });
    expect(mockDb.executions[0].completedAt).toBeUndefined();
    expect(mockDb.approvals).toHaveLength(1);
    expect(mockDb.approvals[0]).toMatchObject({ executionId: 'e1', nodeId: 'approve', message: 'Restart sw1?', status: 'pending' });
    expect(mockDb.approvals[0].state.elements).toBe(elements);
    expect(mockQueue.add).toHaveBeenCalledWith('approval-expire', { approvalId: 'ap1' }, expect.objectContaining({ jobId: 'approval-expire:ap1' }));
    expect(mockSend).toHaveBeenCalledWith('ch1', expect.objectContaining({ subject: 'Approval needed: Fix it (sw1)' }));

    // The workflow is edited while it waits; the decision still runs the graph that paused.
    mockDb.automations[0].elements = [node('t', 'trigger', 'manual')];
    await approvals.decide('ap1', { decision: 'approved', user: { id: 'u1', role: 'operator' } });
    mockAlerts.raise.mockClear();
    const second = await resumeAutomation({ executionId: 'e1' });
    expect(second.status).toBe('success');
    expect(mockDb.executions[0].status).toBe('success');
    expect(mockDb.executions[0].output.results.find((r) => r.nodeId === 'approve')).toMatchObject({ result: 'true', detail: { decision: 'approved', by: 'User u1' } });
    expect(mockAlerts.raise).toHaveBeenCalledTimes(1);

    // A second resume for the same run does nothing.
    expect((await resumeAutomation({ executionId: 'e1' })).status).toBe('success');
  });

  test('the duration is working time: the passes added up, not the wait', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      // Each alert this run raises takes a second.
      mockAlerts.raise.mockImplementation(async () => { jest.setSystemTime(Date.now() + 1000); return { id: 'al1', occurrences: 1 }; });
      await runAutomation({ automationId: 'a1', executionId: 'e1', deviceId: 'd1', trigger: 'manual' });
      expect(mockDb.executions[0].duration).toBe(2000); // "before" and "side"
      jest.setSystemTime(Date.now() + 50 * 60 * 1000);
      await approvals.decide('ap1', { decision: 'approved', user: { id: 'u1', role: 'operator' } });
      await resumeAutomation({ executionId: 'e1' });
      expect(mockDb.executions[0]).toMatchObject({ status: 'success', duration: 3000 });
    } finally {
      jest.useRealTimers();
      mockAlerts.raise.mockImplementation(async (rule, payload) => ({ id: 'al1', occurrences: 1, rule, ...payload }));
    }
  });

  test('a question that draws on config data: events and viewers don\'t get its text', async () => {
    const emit = jest.fn();
    jest.spyOn(require('../../src/websocket/socket.handler'), 'getIO').mockReturnValue({ emit });
    const results = [{ nodeId: 'ai', status: 'ok', result: { summary: 's', ai: { readConfig: true } } }];
    await approvals.request({
      execution: { id: 'e1' },
      automation: { id: 'a1', name: 'Fix it', elements },
      result: { results, waiting: [{ nodeId: 'approve', label: 'approve', message: 'The community changed. OK?', minRole: 'operator', timeoutMinutes: 60 }], state: { steps: {}, taken: [], results } },
    });
    const [viewer] = await approvals.list({}, { role: 'viewer' });
    expect(viewer.message).toContain('Only operators and admins');
    expect(viewer).not.toHaveProperty('state');
    const [operator] = await approvals.list({}, { role: 'operator' });
    expect(operator.message).toBe('The community changed. OK?');
    expect(operator).not.toHaveProperty('state');
    const decided = await approvals.decide('ap1', { decision: 'approved', user: { id: 'u1', role: 'operator' }, note: 'community ok' });
    expect(decided).toMatchObject({ message: 'The community changed. OK?', note: 'community ok' });
    expect(emit).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(/community/i);
    expect(JSON.stringify(emit.mock.calls)).not.toContain('"state"');
  });

  test('disabled while it waited: the resumed run fails with the reason', async () => {
    await runAutomation({ automationId: 'a1', executionId: 'e1', deviceId: 'd1', trigger: 'manual' });
    mockDb.automations[0].enabled = false;
    await approvals.decide('ap1', { decision: 'approved', user: { id: 'u1', role: 'admin' } });
    const outcome = await resumeAutomation({ executionId: 'e1' });
    expect(outcome.status).toBe('failed');
    expect(mockDb.executions[0].error).toContain('disabled while it waited');
  });

  test('a decision whose resume job was lost is saved, and the second sweep resumes the run', async () => {
    await runAutomation({ automationId: 'a1', executionId: 'e1', deviceId: 'd1', trigger: 'manual' });
    expect(await approvals.recoverWaiting()).toEqual({ resumed: 0, failed: 0 }); // waiting for a person
    mockQueue.add.mockRejectedValueOnce(new Error('Redis is down'));
    const approval = await approvals.decide('ap1', { decision: 'approved', user: { id: 'u1', role: 'operator' } });
    expect(approval.status).toBe('approved');
    await new Promise((r) => setImmediate(r));
    mockQueue.add.mockClear();
    expect(await approvals.recoverWaiting()).toEqual({ resumed: 0, failed: 0 });
    expect(await approvals.recoverWaiting()).toEqual({ resumed: 1, failed: 0 });
    await new Promise((r) => setImmediate(r));
    expect(mockQueue.add).toHaveBeenCalledWith('resume', { executionId: 'e1' }, expect.any(Object));
    expect((await resumeAutomation({ executionId: 'e1' })).status).toBe('success');
    expect(await approvals.recoverWaiting()).toEqual({ resumed: 0, failed: 0 });
  });

  test('Redis never answering does not hold up a decision', async () => {
    await runAutomation({ automationId: 'a1', executionId: 'e1', deviceId: 'd1', trigger: 'manual' });
    mockQueue.add.mockImplementationOnce(() => new Promise(() => {}));
    expect((await approvals.decide('ap1', { decision: 'rejected', user: { id: 'u1', role: 'operator' } })).status).toBe('rejected');
  });

  test('a run waiting for nothing (a crash while it was being paused) fails at the second sweep', async () => {
    mockDb.executions[0].status = 'waiting';
    expect(await approvals.recoverWaiting()).toEqual({ resumed: 0, failed: 0 });
    expect(await approvals.recoverWaiting()).toEqual({ resumed: 0, failed: 1 });
    expect(mockDb.executions[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('Interrupted') });
  });

  test('cancelled during the pass that would wait: the run stays cancelled', async () => {
    mockPrisma.execution.updateMany.mockImplementationOnce(async ({ where, data }) => {
      // the cancel route got there first
      mockDb.executions[0].status = 'cancelled';
      return { count: mockDb.executions.filter((r) => matches(r, where)).length, data };
    });
    const outcome = await runAutomation({ automationId: 'a1', executionId: 'e1', deviceId: 'd1', trigger: 'manual' });
    expect(outcome.status).toBe('cancelled');
    expect(mockDb.approvals).toHaveLength(0);
  });
});
