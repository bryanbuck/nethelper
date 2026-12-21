/**
 * services/system-rollup.service: hourly cloud API call and job-run tallies
 * from the two in-memory ledgers' listeners, written by adding to the hour's
 * row, read back as an hourly trend, and pruned after the retention.
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }));

const mockPrisma = {
  $executeRaw: jest.fn(async () => 0),
  systemHour: { findMany: jest.fn(async () => []) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const apiStats = require('../../src/services/cloud-providers/api-stats');
const runStats = require('../../src/services/run-stats');
const {
  SystemRollupService, SystemRollupError, pointOf, windowOf, ENV_KEY,
} = require('../../src/services/system-rollup.service');

const H = 3600 * 1000;
const T0 = Date.parse('2026-12-21T10:00:00Z');
let service;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.SYSTEM_HISTORY_RETENTION_DAYS;
  mockPrisma.$executeRaw.mockImplementation(async () => 0);
  mockPrisma.systemHour.findMany.mockResolvedValue([]);
  service = new SystemRollupService();
});

afterEach(async () => {
  clearInterval(service.timer);
  service.unsubscribe.forEach((off) => off());
});

describe('recordCloud', () => {
  it('tallies calls per integration and hour by outcome, with call times', () => {
    service.recordCloud({ integrationId: 'i1', name: 'Lab Central', outcome: 'ok', durationMs: 120, at: T0 });
    service.recordCloud({ integrationId: 'i1', outcome: 'rate-limited', durationMs: 40, at: T0 + 1000 });
    service.recordCloud({ integrationId: 'i1', outcome: 'error', durationMs: null, at: T0 + 2000 });
    service.recordCloud({ integrationId: 'i1', outcome: 'ok', durationMs: 80, at: T0 + H });
    service.recordCloud({ integrationId: null, outcome: 'ok', durationMs: 10, at: T0 });

    const [first, second] = service.pending((t) => t.key === 'i1');
    expect(first).toMatchObject({
      kind: 'cloud', key: 'i1', hour: T0, label: 'Lab Central', count: 3, ok: 1, limited: 1, failed: 1, msMin: 40, msMax: 120, msSum: 160, msCount: 2,
    });
    expect(second).toMatchObject({ hour: T0 + H, count: 1, ok: 1 });
    expect(service.pending((t) => t.key === ENV_KEY)).toHaveLength(1);
  });
});

describe('recordRun', () => {
  it('counts runs, failures, scheduled overruns and skipped runs per job and hour', () => {
    const base = { name: 'topology', label: 'Network Map', intervalMs: 600000, at: T0 };
    service.recordRun({ ...base, record: { durationMs: 300000, ok: true, overrun: false, manual: false } });
    service.recordRun({ ...base, record: { durationMs: 700000, ok: true, overrun: true, manual: false } });
    service.recordRun({ ...base, record: { durationMs: 900000, ok: false, overrun: true, manual: true } }); // manual: no overrun
    service.recordRun({ ...base, skipped: true });

    expect(service.pending()).toEqual([expect.objectContaining({
      kind: 'job', key: 'topology', label: 'Network Map', intervalMs: 600000,
      count: 3, ok: 2, failed: 1, overruns: 1, limited: 1, msMin: 300000, msMax: 900000, msSum: 1900000, msCount: 3,
    })]);
  });

  it('ignores a call without a job name or a record', () => {
    service.recordRun({ at: T0, record: { durationMs: 1 } });
    service.recordRun({ name: 'x', at: T0 });
    expect(service.pending()).toEqual([expect.objectContaining({ key: 'x', count: 0 })]);
  });
});

describe('listeners', () => {
  it('hears the cloud API ledger and the job ledger once started, and stops hearing on stop', async () => {
    service.start();
    apiStats.record({ id: 'i9', name: 'Mist', provider: 'juniper_mist' }, { outcome: 'ok', durationMs: 5 });
    await runStats.track('rollup-test-job', { label: 'Rollup test', intervalMs: 60000 }, async () => 1);
    expect(service.pending((t) => t.kind === 'cloud' && t.key === 'i9')).toHaveLength(1);
    expect(service.pending((t) => t.kind === 'job' && t.key === 'rollup-test-job')[0]).toMatchObject({ count: 1, ok: 1, label: 'Rollup test' });

    await service.stop();
    apiStats.record({ id: 'i9' }, { outcome: 'ok', durationMs: 5 });
    expect(service.pending()).toEqual([]);
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1); // stop() flushed
  });

  it('a throwing listener never breaks the ledger it listens to', async () => {
    const off = apiStats.onRecord(() => { throw new Error('boom'); });
    const offRun = runStats.onRun(() => { throw new Error('boom'); });
    expect(() => apiStats.record({ id: 'i1' }, { outcome: 'ok' })).not.toThrow();
    await expect(runStats.track('rollup-throw-job', {}, async () => 'done')).resolves.toBe('done');
    off();
    offRun();
  });
});

describe('flush', () => {
  it('writes every tally once and keeps them when the write fails', async () => {
    service.recordCloud({ integrationId: 'i1', outcome: 'ok', durationMs: 1, at: Date.now() });
    mockPrisma.$executeRaw.mockRejectedValueOnce(new Error('db down'));
    await service.flush();
    expect(service.pending()).toHaveLength(1);
    mockPrisma.$executeRaw.mockResolvedValueOnce(1);
    await service.flush();
    expect(service.pending()).toHaveLength(0);
    expect(service.stats()).toMatchObject({ pending: 0, lastFlush: { tallies: 1, written: 1 } });
  });
});

describe('history', () => {
  it('returns stored hours plus the unwritten one, oldest first, with the newest label and interval', async () => {
    const now = T0 + 30 * 60000;
    mockPrisma.systemHour.findMany.mockResolvedValue([
      { kind: 'job', key: 'topology', hour: new Date(T0 - H), label: 'Old name', count: 2, ok: 2, failed: 0, limited: 0, overruns: 0, msMin: 10, msMax: 30, msSum: BigInt(40), msCount: 2, intervalMs: 600000 },
      { kind: 'job', key: 'topology', hour: new Date(T0), label: 'Network Map', count: 1, ok: 1, failed: 0, limited: 0, overruns: 0, msMin: 20, msMax: 20, msSum: BigInt(20), msCount: 1, intervalMs: null },
    ]);
    service.recordRun({ name: 'topology', at: T0 + 60000, record: { durationMs: 40, ok: false } });
    service.recordRun({ name: 'other', at: T0, record: { durationMs: 1 } });

    const out = await service.history({ kind: 'job', key: 'topology', range: '24h' }, now);
    expect(mockPrisma.systemHour.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ kind: 'job', key: 'topology' }),
    }));
    expect(out).toMatchObject({ range: '24h', label: 'Network Map', intervalMs: 600000, retentionDays: 90 });
    expect(out.points).toEqual([
      expect.objectContaining({ at: new Date(T0 - H).toISOString(), count: 2, avgMs: 20 }),
      expect.objectContaining({ at: new Date(T0).toISOString(), count: 2, ok: 1, failed: 1, minMs: 20, maxMs: 40, avgMs: 30 }),
    ]);
  });

  it('refuses an unknown kind, a missing key and an unknown range', async () => {
    await expect(service.history({ kind: 'disk', key: 'x' })).rejects.toBeInstanceOf(SystemRollupError);
    await expect(service.history({ kind: 'job' })).rejects.toThrow(/key is required/);
    await expect(service.history({ kind: 'job', key: 'x', range: '1y' })).rejects.toThrow(/range must be one of/);
  });
});

describe('prune', () => {
  it('deletes rows past the retention in batches', async () => {
    process.env.SYSTEM_HISTORY_RETENTION_DAYS = '30';
    mockPrisma.$executeRaw.mockResolvedValueOnce(10000).mockResolvedValueOnce(5);
    await expect(service.prune(new Date(T0))).resolves.toEqual({ systemHours: 10005 });
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(2);
    const cutoff = mockPrisma.$executeRaw.mock.calls[0][1];
    expect(cutoff).toBe(new Date(T0 - 30 * 24 * H).toISOString());
  });
});

describe('pure helpers', () => {
  it('pointOf averages only the timed ones and leaves out what was not measured', () => {
    expect(pointOf({ hour: T0, count: 3, ok: 3, failed: 0, limited: 0, overruns: 0, msMin: null, msMax: null, msSum: 0, msCount: 0 }))
      .toMatchObject({ minMs: null, avgMs: null, maxMs: null });
  });

  it('windowOf defaults to 24h and takes only the known ranges', () => {
    expect(windowOf(undefined, T0)).toEqual({ range: '24h', from: new Date(T0 - 24 * H), to: new Date(T0) });
    expect(windowOf('90d', T0).from).toEqual(new Date(T0 - 90 * 24 * H));
    expect(() => windowOf('5m', T0)).toThrow(SystemRollupError);
  });
});
