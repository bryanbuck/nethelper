/**
 * Port Identity collection settings (services/ports/port-client-config.service.js):
 * effective state, validation, the repeatable job, and the purge.
 */
const mockRows = [];
const mockPrisma = {
  portClientConfig: {
    findFirst: jest.fn(async () => mockRows[0] || null),
    create: jest.fn(async ({ data }) => { mockRows[0] = { id: 'cfg', ...data }; return mockRows[0]; }),
    update: jest.fn(async ({ data }) => { Object.assign(mockRows[0], data); return mockRows[0]; }),
  },
  portClient: { count: jest.fn(async () => 7), deleteMany: jest.fn(() => ({ count: 7 })) },
  portReadState: {
    findMany: jest.fn(async () => [{ deviceId: 'a' }, { deviceId: 'b' }]),
    aggregate: jest.fn(async () => ({ _max: { lastSuccessAt: new Date('2026-11-12T10:00:00Z') } })),
    deleteMany: jest.fn(() => ({ count: 3 })),
  },
  portNote: { deleteMany: jest.fn() },
  portNoteRevision: { deleteMany: jest.fn() },
  $transaction: jest.fn(async (ops) => Promise.all(ops)),
};
const mockQueue = {
  getRepeatableJobs: jest.fn(async () => [{ name: 'collect', key: 'old', every: 1800000 }, { name: 'other', key: 'x' }]),
  removeRepeatableByKey: jest.fn(async () => {}),
  add: jest.fn(async () => ({})),
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/config/bull', () => ({ getQueue: () => mockQueue }));
jest.mock('../../src/services/discovery.service', () => ({ lookupVendor: () => null }));
const mockAlerts = { clearExcept: jest.fn(async () => 0) };
jest.mock('../../src/services/alert.service', () => mockAlerts);

const config = require('../../src/services/ports/port-client-config.service');
const collector = require('../../src/services/ports/port-client.service');

beforeEach(() => {
  mockRows.length = 0;
  delete process.env.PORT_CLIENTS_ENABLED;
  delete process.env.PORT_CLIENT_INTERVAL;
  jest.clearAllMocks();
});

describe('effective()', () => {
  test('no row: on, at the environment interval', () => {
    process.env.PORT_CLIENT_INTERVAL = '600000';
    expect(config.effective(null)).toEqual({ enabled: true, intervalMs: 600000, reason: null });
  });

  test('the saved row decides', () => {
    expect(config.effective({ enabled: false, intervalMs: 900000 })).toEqual({ enabled: false, intervalMs: 900000, reason: 'settings' });
  });

  test('PORT_CLIENTS_ENABLED=false is a hard off', () => {
    process.env.PORT_CLIENTS_ENABLED = 'false';
    expect(config.effective({ enabled: true, intervalMs: 900000 })).toEqual({ enabled: false, intervalMs: 900000, reason: 'server' });
  });
});

describe('save()', () => {
  test('rejects a bad interval and an empty body', async () => {
    await expect(config.save({ intervalMs: 1000 })).rejects.toThrow(/between 5 minutes and 24 hours/);
    await expect(config.save({ intervalMs: 25 * 3600 * 1000 })).rejects.toThrow(/between/);
    await expect(config.save({ enabled: 'yes' })).rejects.toThrow(/true or false/);
    await expect(config.save({})).rejects.toThrow(/Nothing to save/);
    expect(mockQueue.add).not.toHaveBeenCalled();
  });

  test('a new interval replaces the one repeatable job and reaches the collector', async () => {
    const saved = await config.save({ intervalMs: 600000 }, 'admin-1');
    expect(mockRows[0]).toMatchObject({ enabled: true, intervalMs: 600000, updatedById: 'admin-1' });
    expect(mockQueue.removeRepeatableByKey).toHaveBeenCalledTimes(1);
    expect(mockQueue.removeRepeatableByKey).toHaveBeenCalledWith('old');
    expect(mockQueue.add).toHaveBeenCalledWith('collect', {}, expect.objectContaining({ repeat: { every: 600000 } }));
    expect(mockAlerts.clearExcept).not.toHaveBeenCalled();
    expect(collector.intervalMs).toBe(600000);
    expect(collector.collection).toEqual({ enabled: true, reason: null });
    expect(saved).toMatchObject({
      enabled: true, active: true, intervalMs: 600000, serverDisabled: false, stored: { clients: 7, switches: 2 },
    });
  });

  test('turning it off removes the job and adds none', async () => {
    await config.save({ enabled: false });
    expect(mockQueue.removeRepeatableByKey).toHaveBeenCalledWith('old');
    expect(mockQueue.add).not.toHaveBeenCalled();
    expect(collector.collection).toEqual({ enabled: false, reason: 'settings' });
    // No read will clear the alerts only reads clear: resolved now.
    expect(mockAlerts.clearExcept).toHaveBeenCalledWith('port.stp-inconsistent', []);
    expect(mockAlerts.clearExcept).toHaveBeenCalledWith('port.expected-client', []);
  });

  test('saved on, server off: stays off and says so', async () => {
    process.env.PORT_CLIENTS_ENABLED = 'false';
    const saved = await config.save({ enabled: true });
    expect(mockQueue.add).not.toHaveBeenCalled();
    expect(saved).toMatchObject({ enabled: true, active: false, serverDisabled: true });
    expect(collector.collection).toEqual({ enabled: false, reason: 'server' });
  });
});

test('purgeClients() drops sightings and read states, never notes', async () => {
  expect(await config.purgeClients()).toEqual({ clients: 7, readStates: 3 });
  expect(mockPrisma.portClient.deleteMany).toHaveBeenCalledWith({});
  expect(mockPrisma.portReadState.deleteMany).toHaveBeenCalledWith({});
  expect(mockPrisma.portNote.deleteMany).not.toHaveBeenCalled();
  expect(mockPrisma.portNoteRevision.deleteMany).not.toHaveBeenCalled();
  expect(mockAlerts.clearExcept).toHaveBeenCalledWith('port.expected-client', []);
});
