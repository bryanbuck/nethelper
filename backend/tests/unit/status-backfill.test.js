/** Days before the recorder first ran, worked out from the logged status changes. */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }));
jest.mock('../../src/services/reports/report-config.service', () => ({ timeZone: jest.fn(async () => 'UTC') }));
const mockPrisma = {
  deviceDay: { findFirst: jest.fn(), createMany: jest.fn(async ({ data }) => ({ count: data.length })) },
  device: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const {
  run, runningSpans, statusSegments, daysOf,
} = require('../../src/services/reports/status-backfill');

const at = (iso) => Date.parse(`2026-12-${iso}:00Z`);
const H = 3600;
const FROM = at('01T00:00');
const TO = at('04T00:00');
const ev = (iso, type, previous) => ({ type, previous: previous || null, occurredAt: new Date(at(iso)) });
const direct = { managementMode: 'direct' };
const cloud = { managementMode: 'cloud' };
const days = (device, lanes, spans = [[FROM, TO]], zone = 'UTC') => daysOf(statusSegments(device, lanes, FROM, TO), spans, zone);

describe('the status it had', () => {
  it('an outage over midnight counts once, on the day it began', () => {
    const lanes = { ping: { events: [ev('01T22:00', 'ping.offline', 'online'), ev('02T03:00', 'ping.online', 'offline')] } };
    expect(days(direct, lanes)).toEqual([
      expect.objectContaining({ day: '2026-12-01', online: 22 * H, offline: 2 * H, outages: 1, longestOutage: 2 * H, runningOutage: 2 * H, lastStatus: 'offline' }),
      expect.objectContaining({ day: '2026-12-02', online: 21 * H, offline: 3 * H, outages: 0, longestOutage: 5 * H, runningOutage: 0, lastStatus: 'online' }),
      expect.objectContaining({ day: '2026-12-03', online: 24 * H, offline: 0, outages: 0 }),
    ]);
  });
  it('time before anything was known is left out, and already offline then is no outage', () => {
    const [first, ...rest] = days(direct, { ping: { events: [ev('02T06:00', 'ping.offline')] } });
    expect(first).toMatchObject({ day: '2026-12-02', online: 0, offline: 18 * H, outages: 0 });
    expect(rest).toHaveLength(1);
    expect(days(direct, {})).toEqual([]);
  });
  it('a device that never changed keeps the state it had before', () => {
    expect(days(direct, { ping: { events: [], prior: { type: 'ping.online' } } }).map((d) => d.online)).toEqual([24 * H, 24 * H, 24 * H]);
  });
  it('cloud and ping disagreeing is warning, and going on to offline is an outage', () => {
    const lanes = {
      ping: { events: [ev('01T10:00', 'ping.offline', 'online')] },
      cloud: { events: [ev('01T12:00', 'cloud.offline', 'online')] },
    };
    expect(days(cloud, lanes)[0]).toMatchObject({ online: 10 * H, warning: 2 * H, offline: 12 * H, outages: 1 });
  });
  it('a cloud it has left, or that a direct device no longer has, says nothing after', () => {
    const ping = { events: [], prior: { type: 'ping.online' } };
    expect(days(direct, { ping, cloud: { events: [ev('02T00:00', 'cloud.removed', 'offline')] } }).map((d) => d.warning)).toEqual([24 * H, 0, 0]);
    expect(days(direct, { ping, cloud: { events: [], prior: { type: 'cloud.offline' } } })[0]).toMatchObject({ online: 24 * H, warning: 0 });
  });
  it('a deciding check comes before ping', () => {
    const lanes = { ping: { events: [], prior: { type: 'ping.online' } }, check: { events: [ev('01T06:00', 'check.offline', 'online'), ev('01T07:00', 'check.unknown', 'offline')] } };
    expect(days(direct, lanes)[0]).toMatchObject({ online: 23 * H, offline: H, outages: 1 });
  });
});

describe('time NetHelper was stopped', () => {
  const hour = (iso) => at(iso);
  it('is known from its hourly history, and only since that began', () => {
    const hours = [hour('02T00:00'), hour('02T01:00'), hour('02T05:00')];
    expect(runningSpans(hours, hour('02T00:00'), FROM, TO)).toEqual([[FROM, at('02T02:00')], [at('02T05:00'), at('02T06:00')]]);
    expect(runningSpans([], null, FROM, TO)).toEqual([[FROM, TO]]);
    // History older than the period: no hour in it means it did not run at all.
    expect(runningSpans([], FROM - 1, FROM, TO)).toEqual([]);
  });
  it('is credited to nothing, and an outage going on through it is still one', () => {
    const spans = [[FROM, at('01T10:00')], [at('01T20:00'), TO]];
    const lanes = { ping: { events: [ev('01T09:00', 'ping.offline', 'online'), ev('01T21:00', 'ping.online', 'offline')] } };
    expect(days(direct, lanes, spans)[0]).toMatchObject({ online: 12 * H, offline: 2 * H, outages: 1, longestOutage: 2 * H });
  });
});

test('days begin at midnight in the report time zone', () => {
  const lanes = { ping: { events: [ev('02T04:00', 'ping.offline', 'online')] } };
  const row = days(direct, lanes, [[FROM, TO]], 'America/New_York').find((d) => d.day === '2026-12-01');
  expect(row).toMatchObject({ online: 23 * H, offline: H, outages: 1 });
});

describe('run', () => {
  const NOW = at('22T18:00');
  const recorded = (day) => mockPrisma.deviceDay.findFirst.mockImplementation(async ({ where }) => (where ? null : { day: new Date(`${day}T00:00:00Z`) }));
  beforeEach(() => {
    jest.clearAllMocks();
    recorded('2026-12-22');
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'd1', name: 'sw1', type: 'switch', vendor: 'aruba', model: '', location: ' HQ ', managementMode: 'direct' }]);
    mockPrisma.$queryRaw.mockImplementation(async (sql) => {
      const text = sql.join('?');
      if (text.includes('"began"')) return [{ began: null }];
      if (text.includes('DISTINCT ON')) return [{ deviceId: 'd1', type: 'ping.online' }];
      return [];
    });
  });

  it('fills whole days from where the log reaches to the day before the first recorded one', async () => {
    expect(await run(NOW)).toEqual({ days: 29 });
    const { data, skipDuplicates } = mockPrisma.deviceDay.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect([data[0].day, data.at(-1).day].map((d) => d.toISOString().slice(0, 10))).toEqual(['2026-11-23', '2026-12-21']);
    expect(data[0]).toMatchObject({ deviceId: 'd1', name: 'sw1', model: null, site: 'HQ', online: 24 * H, estimated: true });
  });
  it('does nothing twice, nor once the log starts after the first recorded day', async () => {
    mockPrisma.deviceDay.findFirst.mockResolvedValueOnce({ day: new Date() });
    expect(await run(NOW)).toEqual({ days: 0 });
    recorded('2026-11-20');
    expect(await run(NOW)).toEqual({ days: 0 });
    expect(mockPrisma.deviceDay.createMany).not.toHaveBeenCalled();
  });
  it('never throws', async () => {
    mockPrisma.device.findMany.mockRejectedValue(new Error('down'));
    expect(await run(NOW)).toEqual({ days: 0 });
  });
});
