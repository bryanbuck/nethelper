/**
 * services/ping-rollup.service: hourly ping tallies in memory, written by
 * adding to the hour's row, read back as hourly points and monthly
 * availability, and pruned after the retention.
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }));

const mockPrisma = {
  $executeRaw: jest.fn(async () => 0),
  $queryRaw: jest.fn(async () => []),
  devicePingHour: { findMany: jest.fn(async () => []) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const logger = require('../../src/utils/logger');
const {
  PingRollupService, PingRollupError, pointOf, uptimeOf, monthKey, checkTimeZone, KEEP_UNWRITTEN_MS,
} = require('../../src/services/ping-rollup.service');

const H = 3600 * 1000;
const T0 = Date.parse('2026-12-19T10:00:00Z');
const at = (ms) => new Date(T0 + ms);
let service;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PING_HISTORY_RETENTION_DAYS;
  mockPrisma.$executeRaw.mockImplementation(async () => 0);
  mockPrisma.$queryRaw.mockResolvedValue([]);
  mockPrisma.devicePingHour.findMany.mockResolvedValue([]);
  service = new PingRollupService();
});

describe('record', () => {
  it('tallies checks per device and hour: replies, offline checks, response times', () => {
    service.record('d1', { alive: true, time: 4 }, at(0));
    service.record('d1', { alive: true, time: 10 }, at(60_000));
    service.record('d1', { alive: false, offline: false }, at(120_000)); // a miss, not yet offline
    service.record('d1', { alive: false, offline: true }, at(180_000));
    service.record('d1', { alive: true, time: null }, at(240_000)); // a reply without a time
    service.record('d1', { alive: true, time: 7 }, at(H)); // next hour
    service.record('d2', { alive: true, time: 1 }, at(0));

    const [first, second] = service.pendingFor('d1');
    expect(first).toEqual({
      deviceId: 'd1', hour: T0, checks: 5, answered: 3, offline: 1, rttMin: 4, rttMax: 10, rttSum: 14, rttCount: 2,
    });
    expect(second).toMatchObject({ hour: T0 + H, checks: 1, answered: 1, rttMin: 7 });
    expect(service.pendingFor('d2')).toHaveLength(1);
  });

  it('moves a merged device\'s tallies to the target, adding to its own', () => {
    service.record('src', { alive: true, time: 2 }, at(0));
    service.record('dst', { alive: false, offline: true }, at(0));
    service.moveDevices(['src'], 'dst');
    expect(service.pendingFor('src')).toEqual([]);
    expect(service.pendingFor('dst')).toEqual([expect.objectContaining({ checks: 2, answered: 1, offline: 1, rttMin: 2 })]);
  });
});

describe('flush', () => {
  it('writes every tally in one statement that adds to existing rows, then forgets them', async () => {
    service.record('d1', { alive: true, time: 4 }, at(0));
    service.record('d2', { alive: false, offline: true }, at(0));
    mockPrisma.$executeRaw.mockResolvedValue(2);

    expect(await service.flush()).toEqual({ written: 2 });
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = mockPrisma.$executeRaw.mock.calls[0];
    const sql = strings.join('?');
    expect(sql).toMatch(/ON CONFLICT \("deviceId", "hour"\) DO UPDATE/);
    expect(sql).toMatch(/LEAST\("DevicePingHour"\."rttMin"/);
    expect(sql).toMatch(/WHERE EXISTS \(SELECT 1 FROM "Device"/); // a deleted device's tally is skipped
    expect(values[0]).toEqual(['d1', 'd2']);
    expect(values[1]).toEqual([new Date(T0).toISOString(), new Date(T0).toISOString()]); // hours as UTC text
    expect(values[2]).toEqual([1, 1]); // checks
    expect(values[5]).toEqual([4, null]); // rttMin
    expect(service.pendingFor('d1')).toEqual([]);
    expect(service.stats()).toMatchObject({ pending: 0, lastFlush: { tallies: 2, written: 2 } });
  });

  it('keeps the tallies for the next flush when the write fails, adding newer checks to them', async () => {
    jest.useFakeTimers({ now: T0 + 60_000 });
    try {
      service.record('d1', { alive: true, time: 4 }, at(0));
      mockPrisma.$executeRaw.mockRejectedValueOnce(new Error('db down'));
      expect(await service.flush()).toEqual({ written: 0 });
      service.record('d1', { alive: true, time: 6 }, at(30_000));
      expect(service.pendingFor('d1')).toEqual([expect.objectContaining({ checks: 2, rttSum: 10 })]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/could not write 1/));
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops a tally the database refused for too long', () => {
    service.restore([{ deviceId: 'd1', hour: T0, checks: 1, answered: 1, offline: 0, rttMin: 1, rttMax: 1, rttSum: 1, rttCount: 1 }],
      T0 + KEEP_UNWRITTEN_MS + 1);
    expect(service.pendingFor('d1')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/dropped 1/));
  });

  it('writes nothing when nothing was recorded, and concurrent flushes share one write', async () => {
    expect(await service.flush()).toEqual({ written: 0 });
    expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    service.record('d1', { alive: true, time: 1 }, at(0));
    const [a, b] = [service.flush(), service.flush()];
    expect(a).toBe(b);
    await a;
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('stop() also writes checks recorded while a write was running', async () => {
    let release;
    mockPrisma.$executeRaw.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(1); }));
    service.record('d1', { alive: true, time: 1 }, at(0));
    const running = service.flush();
    service.record('d2', { alive: true, time: 2 }, at(0));
    const stopped = service.stop();
    release();
    await Promise.all([running, stopped]);
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(mockPrisma.$executeRaw.mock.calls[1][1]).toEqual(['d2']);
  });

  it('stop() writes what is left', async () => {
    service.start();
    service.record('d1', { alive: true, time: 1 }, at(0));
    await service.stop();
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(service.timer).toBeNull();
  });
});

describe('hours', () => {
  it('returns stored hours with the unwritten tally added, oldest first', async () => {
    mockPrisma.devicePingHour.findMany.mockResolvedValue([
      { deviceId: 'd1', hour: new Date(T0 - H), checks: 60, answered: 57, offline: 0, rttMin: 1, rttMax: 30, rttSum: 285, rttCount: 57 },
      { deviceId: 'd1', hour: new Date(T0), checks: 10, answered: 10, offline: 0, rttMin: 2, rttMax: 4, rttSum: 30, rttCount: 10 },
    ]);
    service.record('d1', { alive: false, offline: true }, at(20 * 60_000)); // same hour as the second row
    service.record('d1', { alive: true, time: 9 }, at(H)); // not stored yet

    const points = await service.hours('d1', at(-2 * H + 5 * 60_000), at(2 * H));
    // The window's start is rounded down to the hour.
    expect(mockPrisma.devicePingHour.findMany.mock.calls[0][0].where.hour.gte).toEqual(new Date(T0 - 2 * H));
    expect(points).toEqual([
      { at: new Date(T0 - H).toISOString(), checks: 60, answered: 57, offline: 0, lossPct: 5, minMs: 1, avgMs: 5, maxMs: 30 },
      { at: new Date(T0).toISOString(), checks: 11, answered: 10, offline: 1, lossPct: 9.1, minMs: 2, avgMs: 3, maxMs: 4 },
      { at: new Date(T0 + H).toISOString(), checks: 1, answered: 1, offline: 0, lossPct: 0, minMs: 9, avgMs: 9, maxMs: 9 },
    ]);
  });
});

describe('months', () => {
  it('groups by month in the asked time zone, newest first, with the unwritten hour', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { month: '2026-11', checks: 1000, answered: 990, offline: 10, rttSum: 4950n, rttCount: 990, rttMin: 1, rttMax: 80, hours: 17, first: new Date('2026-11-29T07:00:00Z'), last: new Date('2026-11-30T23:00:00Z') },
      { month: '2026-12', checks: 100, answered: 95, offline: 0, rttSum: 380n, rttCount: 95, rttMin: 2, rttMax: 9, hours: 2, first: new Date('2026-12-19T08:00:00Z'), last: new Date('2026-12-19T09:00:00Z') },
    ]);
    service.record('d1', { alive: true, time: 4 }, at(0));

    const result = await service.months('d1', { tz: 'America/Chicago', months: 6 });
    const [strings, ...values] = mockPrisma.$queryRaw.mock.calls[0];
    expect(strings.join('?')).toMatch(/AT TIME ZONE 'UTC'\) AT TIME ZONE \?/);
    expect(values).toEqual(['America/Chicago', 'd1']);
    expect(result.timeZone).toBe('America/Chicago');
    expect(result.retentionDays).toBe(90);
    expect(result.months.map((m) => m.month)).toEqual(['2026-12', '2026-11']);
    expect(result.months[0]).toMatchObject({
      uptimePct: 100, checks: 101, answered: 96, offline: 0, hours: 3, avgMs: 4, minMs: 2, maxMs: 9,
      from: '2026-12-19T08:00:00.000Z', to: '2026-12-19T11:00:00.000Z',
    });
    expect(result.months[1]).toMatchObject({ uptimePct: 99, lossPct: 1, avgMs: 5 });
  });

  it('caps the months asked for and defaults to UTC', async () => {
    mockPrisma.$queryRaw.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({
      month: `2025-${String((i % 12) + 1).padStart(2, '0')}-${i}`, checks: 1, answered: 1, offline: 0, rttSum: 1n, rttCount: 1, rttMin: 1, rttMax: 1, hours: 1, first: new Date(T0), last: new Date(T0),
    })));
    const result = await service.months('d1', { months: 99 });
    expect(result.timeZone).toBe('UTC');
    expect(result.months).toHaveLength(13);
  });

  it('refuses a time zone it doesn\'t know', async () => {
    await expect(service.months('d1', { tz: 'Mars/Olympus' })).rejects.toBeInstanceOf(PingRollupError);
    await expect(service.months('d1', { tz: "UTC'; drop" })).rejects.toThrow(/time zone name/);
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('turns a zone Postgres refuses into a 400', async () => {
    mockPrisma.$queryRaw.mockRejectedValue(new Error('time zone "Etc/Unknown" not recognized'));
    await expect(service.months('d1', { tz: 'Europe/Paris' })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('prune', () => {
  it('deletes rows past the retention in batches', async () => {
    process.env.PING_HISTORY_RETENTION_DAYS = '30';
    mockPrisma.$executeRaw.mockResolvedValueOnce(10000).mockResolvedValueOnce(3);
    expect(await service.prune(new Date(T0))).toEqual({ pingHours: 10003 });
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(2);
    const [, cutoff] = mockPrisma.$executeRaw.mock.calls[0];
    expect(cutoff).toBe(new Date(T0 - 30 * 24 * H).toISOString());
  });
});

describe('pure helpers', () => {
  it('pointOf leaves out what wasn\'t measured', () => {
    expect(pointOf({ hour: T0, checks: 0, answered: 0, offline: 0, rttSum: 0, rttCount: 0 }))
      .toMatchObject({ lossPct: null, avgMs: null, minMs: null, maxMs: null });
  });

  it('uptimeOf counts replies against offline checks only', () => {
    expect(uptimeOf(0, 0)).toBeNull();
    expect(uptimeOf(3, 1)).toBe(75);
  });

  it('monthKey follows the time zone', () => {
    expect(monthKey(Date.parse('2026-12-01T03:00:00Z'), 'UTC')).toBe('2026-12');
    expect(monthKey(Date.parse('2026-12-01T03:00:00Z'), 'America/Chicago')).toBe('2026-11');
  });

  it('checkTimeZone takes an IANA name or nothing', () => {
    expect(checkTimeZone(undefined)).toBe('UTC');
    expect(checkTimeZone('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(() => checkTimeZone('nope/zone')).toThrow(PingRollupError);
  });
});
