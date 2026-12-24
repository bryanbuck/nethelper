/**
 * jobs/automation.job: a run cut off by a crash is marked failed and never
 * repeated, whether Bull fails its stalled job or hands it over again.
 */
const { EventEmitter } = require('events');

const mockExecutions = [];
const mockEmit = jest.fn();
const mockRun = jest.fn();
const mockPrisma = {
  automation: {
    findUnique: jest.fn(async () => ({ id: 'a1', name: 'Nightly', elements: [], enabled: true })),
    update: jest.fn(async () => ({})),
  },
  device: { findUnique: jest.fn(async () => null) },
  alert: { findUnique: jest.fn(async () => ({ id: 'x1' })) },
  execution: {
    findUnique: jest.fn(async ({ where }) => mockExecutions.find((e) => e.id === where.id) || null),
    create: jest.fn(async ({ data }) => {
      const row = { id: `new${mockExecutions.length}`, ...data };
      mockExecutions.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }) => Object.assign(mockExecutions.find((e) => e.id === where.id), data)),
    updateMany: jest.fn(async ({ where, data }) => {
      const hit = mockExecutions.filter((e) => e.id === where.id && e.status === where.status);
      hit.forEach((e) => Object.assign(e, data));
      return { count: hit.length };
    }),
  },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: mockEmit }) }));
jest.mock('../../src/services/automation/engine', () => ({ run: mockRun }));
jest.mock('../../src/services/automation/schedule.service', () => ({}));

const automationJob = require('../../src/jobs/automation.job');
const { INTERRUPTED } = require('../../src/services/housekeeping.service');

const stalled = new Error('job stalled more than allowable limit');
let queue;
let runJob;
beforeEach(() => {
  jest.clearAllMocks();
  mockExecutions.length = 0;
  mockRun.mockResolvedValue({ status: 'completed', results: [] });
  queue = new EventEmitter();
  queue.process = jest.fn((name, ...rest) => { if (name === 'run') runJob = rest.at(-1); });
  automationJob(queue);
});
const flush = () => new Promise((resolve) => { setImmediate(resolve); });

test('a stalled job marks its run failed and tells open pages', async () => {
  mockExecutions.push({ id: 'e1', status: 'running', automationId: 'a1' });
  queue.emit('failed', { name: 'run', data: { automationId: 'a1', executionId: 'e1', trigger: 'schedule' } }, stalled);
  await flush();
  expect(mockExecutions[0]).toMatchObject({ status: 'failed', error: INTERRUPTED, completedAt: expect.any(Date) });
  expect(mockEmit).toHaveBeenCalledWith('automation:completed', expect.objectContaining({ executionId: 'e1', status: 'failed', automation: { id: 'a1', name: 'Nightly', elements: [], enabled: true } }));
});

test('a finished or cancelled run, another job and a job without a run are left alone', async () => {
  mockExecutions.push({ id: 'e1', status: 'completed' }, { id: 'e2', status: 'cancelled' });
  queue.emit('failed', { name: 'run', data: { automationId: 'a1', executionId: 'e1' } }, stalled);
  queue.emit('failed', { name: 'run', data: { automationId: 'a1', executionId: 'e2' } }, stalled);
  queue.emit('failed', { name: 'scheduled', data: { scheduleId: 's1' } }, stalled);
  queue.emit('failed', { name: 'run', data: { automationId: 'a1' } }, stalled);
  await flush();
  expect(mockExecutions.map((e) => e.status)).toEqual(['completed', 'cancelled']);
  expect(mockEmit).not.toHaveBeenCalled();
});

test('a run already started is not started again', async () => {
  mockExecutions.push({ id: 'e1', status: 'running' });
  await expect(runJob({ data: { automationId: 'a1', executionId: 'e1', trigger: 'manual' } })).resolves.toMatchObject({ status: 'failed' });
  expect(mockRun).not.toHaveBeenCalled();
  expect(mockExecutions[0]).toMatchObject({ status: 'failed', error: INTERRUPTED });
});

test('an alert-triggered run writes its id on the job, so an interrupted one can be found', async () => {
  const data = { automationId: 'a1', alertId: 'x1', trigger: 'alert:opened' };
  const job = { name: 'run', data, update: jest.fn(async () => {}) };
  let whileRunning;
  mockRun.mockImplementation(async () => {
    // Falsely stalled (a busy event loop) while it runs here: not interrupted.
    queue.emit('failed', { name: 'run', data: { ...data, executionId: 'new0' } }, stalled);
    await flush();
    whileRunning = mockExecutions[0].status;
    return { status: 'completed', results: [] };
  });
  await runJob(job);
  expect(job.update).toHaveBeenCalledWith({ ...data, executionId: 'new0' });
  expect(whileRunning).toBe('running');
  expect(mockExecutions).toHaveLength(1);
  expect(mockExecutions[0].status).toBe('completed');
});

test('a resumed run cut off by a crash is marked failed too, in the queue for AI runs as well', async () => {
  mockExecutions.push({ id: 'e1', status: 'running', automationId: 'a1', deviceId: 'd1', trigger: 'schedule' }, { id: 'e2', status: 'waiting' });
  const ai = new EventEmitter();
  ai.process = jest.fn();
  automationJob.processRuns(ai);
  expect(ai.process.mock.calls.map(([name, n]) => [name, n])).toEqual([['run', 2], ['resume', 2]]);
  ai.emit('failed', { name: 'resume', data: { executionId: 'e1' } }, stalled);
  ai.emit('failed', { name: 'resume', data: { executionId: 'e2' } }, stalled); // not claimed yet: the approvals sweep resumes it
  await flush();
  expect(mockExecutions.map((e) => e.status)).toEqual(['failed', 'waiting']);
  expect(mockEmit).toHaveBeenCalledTimes(1);
  expect(mockEmit).toHaveBeenCalledWith('automation:completed', expect.objectContaining({ executionId: 'e1', automationId: 'a1', deviceId: 'd1', status: 'failed' }));
});

test('only the automation queues refuse to repeat a stalled job', async () => {
  const made = {};
  jest.resetModules();
  jest.doMock('bull', () => function Queue(name, options) {
    made[name] = options;
    return { on: jest.fn(), name };
  });
  for (const file of ['automation', 'device-sync', 'ping-monitor', 'discovery', 'config-backup', 'topology', 'port-clients', 'notification', 'app-backup', 'checks']) {
    jest.doMock(`../../src/jobs/${file}.job`, () => Object.assign(jest.fn(), { processRuns: jest.fn() }));
  }
  await require('../../src/config/bull').initializeQueues();
  expect(made.automation.settings).toEqual({ maxStalledCount: 0 });
  expect(made['automation-ai'].settings).toEqual({ maxStalledCount: 0 });
  expect(Object.keys(made).filter((name) => made[name].settings)).toEqual(['automation', 'automation-ai']);
});
