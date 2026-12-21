/**
 * The device History tab's data (services/device-history.service.js): status
 * lanes from ping./cloud. events, the combined lane, and backup markers.
 */
const mockPrisma = {
  device: { findUnique: jest.fn() },
  deviceEvent: { findFirst: jest.fn(), findMany: jest.fn() },
  configBackup: { findMany: jest.fn(), findFirst: jest.fn() },
  serviceCheck: { findMany: jest.fn(async () => []) },
  checkEvent: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
const mockPingRollup = { hours: jest.fn(async () => []) };
jest.mock('../../src/services/ping-rollup.service', () => mockPingRollup);
const mockCheckRollup = { pointsFor: jest.fn(async () => new Map()) };
jest.mock('../../src/services/checks/check-rollup.service', () => mockCheckRollup);

const {
  getHistory, resolveWindow, buildSegments, checkSegments, combineSegments, overlaySegments, availability, availabilityOf,
} = require('../../src/services/device-history.service');

const t = (hhmm) => new Date(`2026-10-22T${hhmm}:00Z`);
const from = t('00:00');
const to = t('12:00');

describe('resolveWindow', () => {
  const now = t('12:00');
  test('a range ends now', () => {
    expect(resolveWindow({ range: '7d' }, now)).toEqual({ from: new Date(now - 7 * 24 * 3600e3), to: now });
    expect(resolveWindow({ range: '4h' }, now)).toEqual({ from: t('08:00'), to: now });
  });
  test('bad input is refused', () => {
    expect(() => resolveWindow({ range: '1y' }, now)).toThrow(/range must be/);
    expect(() => resolveWindow({ from: 'nope' }, now)).toThrow(/ISO/);
    expect(() => resolveWindow({ from: t('11:00').toISOString(), to: t('10:00').toISOString() }, now)).toThrow(/before/);
    expect(() => resolveWindow({ from: '2026-01-01T00:00:00Z', to: now.toISOString() }, now)).toThrow(/90 days/);
  });
});

describe('availability', () => {
  test('defaults to 24h, 7d and 30d (the 4 h view is the History tab\'s only)', async () => {
    mockPrisma.deviceEvent.findMany.mockResolvedValue([]);
    const result = (await availability(['d1'], undefined, t('12:00'))).get('d1');
    expect(Object.keys(result)).toEqual(['24h', '7d', '30d']);
  });
});

describe('buildSegments', () => {
  test('time before the first known state is unknown', () => {
    expect(buildSegments([{ occurredAt: t('03:00'), type: 'ping.online' }], null, 'ping.', from, to)).toEqual([
      { from, to: t('03:00'), state: 'unknown' },
      { from: t('03:00'), to, state: 'online' },
    ]);
  });

  test('the event before the window gives the starting state; repeats merge', () => {
    const events = [
      { occurredAt: t('02:00'), type: 'cloud.offline' },
      { occurredAt: t('02:30'), type: 'cloud.offline' },
      { occurredAt: t('04:00'), type: 'cloud.online' },
    ];
    expect(buildSegments(events, { type: 'cloud.online' }, 'cloud.', from, to)).toEqual([
      { from, to: t('02:00'), state: 'online' },
      { from: t('02:00'), to: t('04:00'), state: 'offline' },
      { from: t('04:00'), to, state: 'online' },
    ]);
  });
});

describe('combineSegments', () => {
  test('marks where only ping or only the cloud sees the device', () => {
    const ping = [
      { from, to: t('02:00'), state: 'unknown' },
      { from: t('02:00'), to: t('06:00'), state: 'online' },
      { from: t('06:00'), to, state: 'offline' },
    ];
    const cloud = [
      { from, to: t('04:00'), state: 'online' },
      { from: t('04:00'), to: t('08:00'), state: 'offline' },
      { from: t('08:00'), to, state: 'online' },
    ];
    expect(combineSegments(ping, cloud, from, to)).toEqual([
      { from, to: t('04:00'), state: 'online' },
      { from: t('04:00'), to: t('06:00'), state: 'warning', reason: 'ping-only' },
      { from: t('06:00'), to: t('08:00'), state: 'offline' },
      { from: t('08:00'), to, state: 'warning', reason: 'cloud-only' },
    ]);
  });
});

describe('combineSegments after a removal', () => {
  test('a device removed from its cloud follows ping alone', () => {
    const ping = [{ from, to, state: 'online' }];
    const cloud = [{ from, to: t('06:00'), state: 'online' }, { from: t('06:00'), to, state: 'removed' }];
    expect(combineSegments(ping, cloud, from, to)).toEqual([{ from, to, state: 'online' }]);
  });
});

describe('getHistory', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.deviceEvent.findFirst.mockResolvedValue(null);
    mockPrisma.deviceEvent.findMany.mockResolvedValue([]);
    mockPrisma.configBackup.findMany.mockResolvedValue([]);
    mockPrisma.configBackup.findFirst.mockResolvedValue(null);
  });

  test('an unknown device is null', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(null);
    expect(await getHistory('nope', { from: from.toISOString(), to: to.toISOString() })).toBeNull();
  });

  test('a direct device has only the ping lane', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ id: 'd1', managementMode: 'direct', cloudIntegrationId: null });
    const history = await getHistory('d1', { from: from.toISOString(), to: to.toISOString() });
    expect(history.lanes.map((l) => l.key)).toEqual(['ping']);
    expect(history.responseTime).toEqual([]);
  });

  test('carries the hourly response time of the window', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ id: 'd1', managementMode: 'direct', cloudIntegrationId: null });
    const point = { at: from.toISOString(), checks: 60, answered: 60, offline: 0, lossPct: 0, minMs: 1, avgMs: 2, maxMs: 3 };
    mockPingRollup.hours.mockResolvedValueOnce([point]);
    const history = await getHistory('d1', { from: from.toISOString(), to: to.toISOString() });
    expect(mockPingRollup.hours).toHaveBeenCalledWith('d1', from, to);
    expect(history.responseTime).toEqual([point]);
  });

  test('a cloud device gets ping, cloud and combined lanes; a changed backup says since when', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({
      id: 'd1', managementMode: 'cloud', cloudIntegrationId: 'i1', cloudIntegration: { name: 'Lab Mist', provider: 'juniper_mist' },
    });
    mockPrisma.configBackup.findFirst.mockResolvedValue({ id: 'b0', createdAt: t('00:00') });
    mockPrisma.configBackup.findMany.mockResolvedValue([
      { id: 'b1', createdAt: t('01:00'), status: 'success', trigger: 'scheduled', hasChanges: false },
      { id: 'b2', createdAt: t('05:00'), status: 'failed', trigger: 'scheduled', hasChanges: null, error: 'timeout' },
      { id: 'b3', createdAt: t('09:00'), status: 'success', trigger: 'manual', hasChanges: true },
    ]);

    const history = await getHistory('d1', { from: from.toISOString(), to: to.toISOString() });

    expect(history.lanes.map((l) => l.key)).toEqual(['ping', 'cloud', 'combined']);
    expect(history.lanes[1]).toMatchObject({ label: 'Lab Mist', provider: 'juniper_mist' });
    expect(history.markers).toEqual([
      expect.objectContaining({ id: 'b1', changed: false }),
      expect.objectContaining({ id: 'b2', status: 'failed', error: 'timeout', changed: false }),
      expect.objectContaining({ id: 'b3', changed: true, changedSince: t('01:00'), changedSinceId: 'b1' }),
    ]);
  });

  test('a device released from its cloud keeps the cloud lane, named from its events', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ id: 'd1', managementMode: 'direct', cloudIntegrationId: null, cloudIntegration: null });
    mockPrisma.deviceEvent.findFirst.mockImplementation(async ({ where }) => (where.occurredAt ? null : { id: 'e0' }));
    mockPrisma.deviceEvent.findMany.mockImplementation(async ({ where }) => (where.type?.startsWith === 'cloud.' ? [
      { occurredAt: t('01:00'), type: 'cloud.online', data: {} },
      { occurredAt: t('06:00'), type: 'cloud.removed', data: { previous: 'online', integrationName: 'Lab Central', provider: 'aruba_central' } },
    ] : []));

    const history = await getHistory('d1', { from: from.toISOString(), to: to.toISOString() });

    expect(history.lanes.map((l) => l.key)).toEqual(['ping', 'cloud', 'combined']);
    expect(history.lanes[1]).toMatchObject({ label: 'Lab Central', provider: 'aruba_central' });
    expect(history.lanes[1].segments.at(-1)).toMatchObject({ from: t('06:00'), state: 'removed' });
  });
});

describe('a service check that decides the status', () => {
  const seg = (a, b, state) => ({ from: t(a), to: t(b), state });

  test('overlaySegments: the check where it knows, ping elsewhere', () => {
    const check = [seg('00:00', '04:00', 'unknown'), seg('04:00', '08:00', 'online'), seg('08:00', '10:00', 'offline'), seg('10:00', '12:00', 'unknown')];
    const ping = [seg('00:00', '06:00', 'online'), seg('06:00', '12:00', 'offline')];
    expect(overlaySegments(check, ping, from, to)).toEqual([
      { ...seg('00:00', '04:00', 'online'), source: 'ping' },
      { ...seg('04:00', '08:00', 'online'), source: 'check' },
      { ...seg('08:00', '10:00', 'offline'), source: 'check' },
      { ...seg('10:00', '12:00', 'offline'), source: 'ping' },
    ]);
  });

  test('degraded (warning) counts as up in availability', () => {
    expect(availabilityOf([seg('00:00', '06:00', 'warning'), seg('06:00', '12:00', 'offline')])).toMatchObject({ uptimePct: 50, outages: 1 });
  });

  const byPrefix = (events) => async ({ where }) => events.filter((e) => e.type.startsWith(where.type.startsWith)
    && (!where.deviceId?.in || where.deviceId.in.includes(e.deviceId))
    && (!where.occurredAt?.gte || e.occurredAt >= where.occurredAt.gte));
  const EVENTS = [
    { deviceId: 'd1', type: 'ping.offline', occurredAt: t('01:00'), data: {} },
    { deviceId: 'd1', type: 'check.online', occurredAt: t('02:00'), data: { checkId: 'c1', checkName: 'RTSP' } },
  ];

  test('getHistory adds the check lane and a Status lane; its availability follows the Status', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ id: 'd1', managementMode: 'direct', cloudIntegrationId: null });
    mockPrisma.deviceEvent.findFirst.mockResolvedValue(null);
    mockPrisma.deviceEvent.findMany.mockImplementation(byPrefix(EVENTS));
    mockPrisma.configBackup.findMany.mockResolvedValue([]);
    mockPrisma.configBackup.findFirst.mockResolvedValue(null);
    const history = await getHistory('d1', { from: from.toISOString(), to: to.toISOString() });
    expect(history.lanes.map((l) => l.key)).toEqual(['ping', 'check', 'status']);
    expect(history.lanes[1].label).toBe('Check: RTSP');
    expect(history.lanes[2].segments.map((x) => [x.state, x.source])).toEqual([['unknown', 'ping'], ['offline', 'ping'], ['online', 'check']]);
    // 1 h offline (ping), then 10 h online (the check), of 11 known hours
    expect(history.availability).toMatchObject({ uptimePct: 90.9, outages: 1 });
  });

  test('each check on the device has a lane; the deciding one replaces the check.* lane', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ id: 'd1', managementMode: 'direct', cloudIntegrationId: null });
    mockPrisma.deviceEvent.findFirst.mockResolvedValue(null);
    mockPrisma.deviceEvent.findMany.mockImplementation(byPrefix(EVENTS));
    mockPrisma.configBackup.findMany.mockResolvedValue([]);
    mockPrisma.configBackup.findFirst.mockResolvedValue(null);
    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([
      { id: 'c1', name: 'RTSP', type: 'tcp', decidesStatus: true, enabled: true },
      { id: 'c2', name: 'Web', type: 'http', decidesStatus: false, enabled: true },
    ]);
    mockPrisma.checkEvent.findMany.mockResolvedValueOnce([
      { checkId: 'c1', occurredAt: t('02:00'), status: 'up', message: 'Connected', latencyMs: 3 },
      { checkId: 'c2', occurredAt: t('03:00'), status: 'down', message: 'HTTP 502', latencyMs: 40 },
    ]);
    mockPrisma.checkEvent.findFirst.mockImplementation(async ({ where }) => (where.checkId === 'c2'
      ? { checkId: 'c2', occurredAt: t('00:00'), status: 'up', message: 'HTTP 200', latencyMs: 20 } : null));
    mockCheckRollup.pointsFor.mockResolvedValueOnce(new Map([['c2', [{ at: t('03:00').toISOString(), runs: 60, up: 0, degraded: 0, down: 60 }]]]));
    const history = await getHistory('d1', { from: from.toISOString(), to: to.toISOString() });
    expect(history.lanes.map((l) => l.key)).toEqual(['ping', 'check:c1', 'check:c2', 'status']);
    expect(history.lanes[1]).toMatchObject({ label: 'RTSP', decides: true, kind: 'check' });
    expect(history.lanes[2].segments.map((x) => [x.state, x.message])).toEqual([['up', 'HTTP 200'], ['down', 'HTTP 502']]);
    expect(history.lanes[2].latency).toHaveLength(1);
    // Status still follows the deciding check's check.* events
    expect(history.availability).toMatchObject({ uptimePct: 90.9 });
    mockPrisma.checkEvent.findFirst.mockReset();
    mockPrisma.checkEvent.findFirst.mockResolvedValue(null);
  });

  test('checkSegments: unknown before the first change, then each change with its result line', () => {
    expect(checkSegments([
      { occurredAt: t('02:00'), status: 'up', message: 'OK', latencyMs: 5 },
      { occurredAt: t('05:00'), status: 'paused', message: 'Turned off', latencyMs: null },
    ], null, from, to)).toEqual([
      { from, to: t('02:00'), state: 'unknown', message: null, latencyMs: null },
      { from: t('02:00'), to: t('05:00'), state: 'up', message: 'OK', latencyMs: 5 },
      { from: t('05:00'), to, state: 'paused', message: 'Turned off', latencyMs: null },
    ]);
  });

  test('availability() follows the check for devices that have one, ping for the rest', async () => {
    const now = t('12:00');
    mockPrisma.deviceEvent.findMany.mockImplementation(async ({ where, distinct }) => (distinct ? [] : byPrefix([
      ...EVENTS, { deviceId: 'd2', type: 'ping.offline', occurredAt: t('01:00') },
    ])({ where })));
    const out = await availability(['d1', 'd2'], ['24h'], now);
    expect(out.get('d1')['24h']).toMatchObject({ outages: 1, downMs: 3600 * 1000 });
    expect(out.get('d2')['24h']).toMatchObject({ uptimePct: 0, downMs: 11 * 3600 * 1000 });
  });
});
