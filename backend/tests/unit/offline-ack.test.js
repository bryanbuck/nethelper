/**
 * Acknowledging offline devices (alert.service.js): by device or by alert,
 * with or without an alert, undone, and over once the device is no longer
 * displayed offline. Prisma is an in-memory stand-in whose `where` follows
 * SQL: a comparison with NULL is NULL, and so is its negation.
 */
const mockDevices = [];
const mockAlerts = [];
const mockEmit = jest.fn();
const mockSend = jest.fn();

function mockCompare(value, test) {
  if (test === null) return value === null || value === undefined;
  if (typeof test === 'object' && !(test instanceof Date)) {
    if ('in' in test) return value == null ? null : test.in.includes(value);
    if ('not' in test) return test.not === null ? value != null : mockNegate(mockCompare(value, test.not));
    throw new Error(`unsupported filter ${JSON.stringify(test)}`);
  }
  return value == null ? null : value === test;
}
const mockNegate = (v) => (v === null ? null : !v);
const mockAll = (list) => (list.includes(false) ? false : list.includes(null) ? null : true); // eslint-disable-line no-nested-ternary
const mockAny = (list) => (list.includes(true) ? true : list.includes(null) ? null : false); // eslint-disable-line no-nested-ternary
function mockMatches(row, where = {}) {
  return mockAll(Object.entries(where).map(([key, test]) => {
    if (key === 'AND') return mockAll([].concat(test).map((w) => mockMatches(row, w)));
    if (key === 'OR') return mockAny(test.map((w) => mockMatches(row, w)));
    if (key === 'NOT') return mockNegate(mockMatches(row, test));
    return mockCompare(row[key], test);
  }));
}
const mockTable = (rows) => ({
  findMany: jest.fn(async ({ where } = {}) => rows.filter((r) => mockMatches(r, where) === true).map((r) => ({ ...r }))),
  findFirst: jest.fn(async ({ where, select }) => {
    const row = rows.find((r) => mockMatches(r, where) === true);
    return row ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k] ?? null])) : null;
  }),
  findUnique: jest.fn(async ({ where }) => rows.find((r) => mockMatches(r, where) === true) || null),
  update: jest.fn(async ({ where, data }) => Object.assign(rows.find((r) => r.id === where.id), data)),
  updateMany: jest.fn(async ({ where, data }) => {
    const hit = rows.filter((r) => mockMatches(r, where) === true);
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  }),
  create: jest.fn(async ({ data }) => {
    const row = { id: `a${rows.length + 1}`, status: 'open', occurrences: 1, firstSeenAt: new Date(), ...data };
    rows.push(row);
    return row;
  }),
  groupBy: jest.fn(async () => []),
});
const mockPrisma = {
  device: mockTable(mockDevices),
  alert: mockTable(mockAlerts),
  alertRule: { findMany: jest.fn(async () => []) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: mockEmit }) }));
jest.mock('../../src/utils/status-broadcast', () => ({ send: mockSend }));

const { AlertService } = require('../../src/services/alert.service');

const USER = { id: 'u1' };
const device = (over = {}) => {
  const row = {
    id: 'd1', name: 'sw1', type: 'switch', managementMode: 'cloud', pingStatus: 'offline', cloudStatus: 'offline', checkStatus: null, offlineAckedAt: null, ...over,
  };
  mockDevices.push(row);
  return row;
};
const subject = { subjectKey: 'd1', deviceId: 'd1' };
const offline = { ...subject, title: 'sw1 is offline' };

let alerts;
let opened;
beforeEach(() => {
  mockDevices.length = 0;
  mockAlerts.length = 0;
  jest.clearAllMocks();
  alerts = new AlertService();
  opened = jest.fn();
  alerts.on('opened', opened);
});
afterEach(() => alerts.stop());
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

test('acknowledging by device marks it, takes its ping and cloud alerts along, and leaves others alone', async () => {
  const down = device();
  const up = device({ id: 'd2', pingStatus: 'online', cloudStatus: 'online' });
  await alerts.raise('device.offline', offline);
  await alerts.raise('device.cloud-offline', offline);
  await alerts.raise('backup.failed', { ...subject, title: 'Backup failed' });

  expect(await alerts.acknowledgeDevices(['d1', 'd2', 'd1'], USER)).toEqual({ updated: 1, notOffline: 1 });
  expect(down.offlineAckedAt).toBeInstanceOf(Date);
  expect(up.offlineAckedAt).toBeNull();
  expect(mockAlerts.map((a) => [a.rule, a.status, a.acknowledgedById])).toEqual([
    ['device.offline', 'acknowledged', 'u1'], ['device.cloud-offline', 'acknowledged', 'u1'], ['backup.failed', 'open', undefined],
  ]);
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith({ deviceId: 'd1', deviceName: 'sw1', status: 'offline', offlineAckedAt: down.offlineAckedAt });
});

test('a device offline without an alert can be acknowledged, and that ends when it answers', async () => {
  const watched = device({ type: 'endpoint', managementMode: 'direct' });
  expect(await alerts.acknowledgeDevices(['d1'], USER)).toEqual({ updated: 1, notOffline: 0 });
  await alerts.clear('device.watched-offline', subject); // still offline (alerts turned off)
  expect(watched.offlineAckedAt).toBeInstanceOf(Date);
  watched.pingStatus = 'online';
  await alerts.clear('device.watched-offline', subject);
  expect(watched.offlineAckedAt).toBeNull();
});

test.each(['device.offline', 'device.cloud-offline'])('acknowledging the %s alert marks the device', async (rule) => {
  const down = device();
  const alert = await alerts.raise(rule, offline);
  await alerts.acknowledge([alert.id], USER);
  expect(down.offlineAckedAt).toBeInstanceOf(Date);
});

test('an outage already acknowledged stays quiet when the cloud notices it too', async () => {
  device();
  const first = await alerts.raise('device.offline', offline);
  await alerts.acknowledgeDevices(['d1'], USER);
  await settled();
  opened.mockClear();
  mockEmit.mockClear();

  const second = await alerts.raise('device.cloud-offline', offline);
  await settled();
  expect(second).toMatchObject({ status: 'acknowledged', acknowledgedById: 'u1' });
  expect(second.id).not.toBe(first.id);
  expect(opened).not.toHaveBeenCalled(); // no notification, no automation
  expect(mockEmit.mock.calls.map((c) => c[0])).toEqual(['alert:updated']);
  // Only its offline alerts: anything else about the device still opens
  expect(await alerts.raise('backup.failed', offline)).toMatchObject({ status: 'open' });
});

test('"not answering ping" acknowledged while the cloud sees the device up does not hide a real outage', async () => {
  const unreachable = device({ cloudStatus: 'online' }); // displayed as warning
  const alert = await alerts.raise('device.offline', offline);
  await alerts.acknowledge([alert.id], USER);
  expect(unreachable.offlineAckedAt).toBeNull();
  expect(await alerts.acknowledgeDevices(['d1'], USER)).toEqual({ updated: 0, notOffline: 1 });

  unreachable.cloudStatus = 'offline';
  expect(await alerts.raise('device.cloud-offline', offline)).toMatchObject({ status: 'open' });
  await settled();
  expect(opened).toHaveBeenCalledTimes(2);
});

test('the next outage alerts again', async () => {
  const row = device();
  await alerts.raise('device.offline', offline);
  await alerts.acknowledgeDevices(['d1'], USER);
  Object.assign(row, { pingStatus: 'online', cloudStatus: 'online' });
  await alerts.clear('device.offline', subject);
  expect(row.offlineAckedAt).toBeNull();
  row.pingStatus = 'offline';
  row.cloudStatus = 'offline';
  expect(await alerts.raise('device.offline', offline)).toMatchObject({ status: 'open' });
});

test('undo opens its alerts again; a device never acknowledged is left alone', async () => {
  const row = device();
  device({ id: 'd2' });
  await alerts.raise('device.offline', offline);
  await alerts.acknowledgeDevices(['d1'], USER);
  mockSend.mockClear();
  expect(await alerts.unacknowledgeDevices(['d1', 'd2'])).toEqual({ updated: 1 });
  expect(row.offlineAckedAt).toBeNull();
  expect(mockAlerts[0]).toMatchObject({ status: 'open', acknowledgedAt: null, acknowledgedById: null });
  expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'd1', offlineAckedAt: null }));
});

test('at start, marks on devices no longer offline go (whatever fields are empty)', async () => {
  const at = new Date();
  const rows = {
    down: device({ id: 'down', offlineAckedAt: at }),
    warning: device({ id: 'warning', cloudStatus: 'online', offlineAckedAt: at }),
    unknown: device({ id: 'unknown', managementMode: 'direct', pingStatus: null, offlineAckedAt: at }),
    cloudOnly: device({ id: 'cloudOnly', pingStatus: null, offlineAckedAt: at }),
    checkUp: device({ id: 'checkUp', type: 'endpoint', checkStatus: 'online', offlineAckedAt: at }),
  };
  await alerts.endOfflineAck();
  expect(Object.keys(rows).filter((k) => rows[k].offlineAckedAt)).toEqual(['down', 'cloudOnly']);
});
