/**
 * services/health-watch.service: each of NetHelper's own conditions raises
 * and clears at its thresholds, and one failing source leaves the others
 * reporting.
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));

const mockAlerts = {
  raise: jest.fn(async () => null),
  clear: jest.fn(async () => null),
  clearExcept: jest.fn(async () => 0),
};
jest.mock('../../src/services/alert.service', () => mockAlerts);

const mockRunStats = { conditions: jest.fn(() => []) };
jest.mock('../../src/services/run-stats', () => mockRunStats);

const mockStatus = { history: [], storageVolumes: jest.fn(async () => []) };
jest.mock('../../src/services/system-status.service', () => mockStatus);

const mockLive = {
  stats: jest.fn(() => ({ enabled: true, monitors: 3, connected: 3, always: 3, limit: 200 })),
  unsupportedReason: jest.fn((device) => (device.ipAddress ? null : 'Live state needs the device IP address')),
};
jest.mock('../../src/services/live/state-monitor.service', () => mockLive);

const mockPrisma = {
  $queryRaw: jest.fn(async () => [{ connections: 10, maxConnections: 100 }]),
  device: { findMany: jest.fn(async () => []) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const watch = require('../../src/services/health-watch.service');
const { diskVerdict, groupVolumes, loopVerdict, dbVerdict, liveVerdict, GIB } = watch;

const raised = (rule) => mockAlerts.raise.mock.calls.filter(([key]) => key === rule);
const cleared = (rule) => mockAlerts.clear.mock.calls.filter(([key]) => key === rule);
const kept = (rule) => mockAlerts.clearExcept.mock.calls.find(([key]) => key === rule)?.[1];

beforeEach(() => {
  jest.clearAllMocks();
  mockRunStats.conditions.mockReturnValue([]);
  mockStatus.history = [];
  mockStatus.storageVolumes.mockResolvedValue([]);
  mockLive.stats.mockReturnValue({ enabled: true, monitors: 3, connected: 3, always: 3, limit: 200 });
  mockPrisma.$queryRaw.mockResolvedValue([{ connections: 10, maxConnections: 100 }]);
});

describe('disk', () => {
  test('raises under 10% free, clears only above 15%, holds in between', () => {
    expect(diskVerdict({ total: 100 * GIB, free: 9 * GIB })).toBe('raise');
    expect(diskVerdict({ total: 100 * GIB, free: 12 * GIB })).toBeNull();
    expect(diskVerdict({ total: 100 * GIB, free: 16 * GIB })).toBe('clear');
  });

  test('on a large volume, under 1 GB free raises whatever the share', () => {
    expect(diskVerdict({ total: 2000 * GIB, free: 0.9 * GIB })).toBe('raise');
    // A small volume is judged by its share alone: 1.5 GB of 5 GB is plenty.
    expect(diskVerdict({ total: 5 * GIB, free: 1.5 * GIB })).toBe('clear');
    expect(diskVerdict({ total: 0, free: 0 })).toBeNull();
  });

  test('folders on one volume share one alert', async () => {
    mockStatus.storageVolumes.mockResolvedValue([
      { label: 'Config backups', path: '/data/config-backups', dev: 66, total: 100 * GIB, free: 5 * GIB },
      { label: 'Application backups', path: '/data/app-backups', dev: 66, total: 100 * GIB, free: 5 * GIB },
      { label: 'Logs', path: '/var/log/nethelper', dev: 70, total: 100 * GIB, free: 60 * GIB },
      { label: 'Git mirror', path: '/mnt/gone', error: 'Not created yet' },
    ]);
    await watch.checkDisk();
    expect(raised('system.disk-low')).toHaveLength(1);
    const [, payload, options] = raised('system.disk-low')[0];
    expect(payload).toMatchObject({ subjectKey: 'volume:66', title: 'Low disk space: Config backups, Application backups' });
    expect(payload.message).toMatch(/5\.0 GB free of 100 GB \(5%\)/);
    expect(options).toEqual({ bump: false });
    // The healthy volume is not in the keep list, so its alert (if any) resolves.
    expect(kept('system.disk-low')).toEqual(['volume:66']);
  });

  test('a volume that cannot be read this pass keeps the alert it had; a healthy one loses it', async () => {
    const low = { label: 'Logs', path: '/var/log/nethelper', dev: 70, total: 100 * GIB, free: 2 * GIB };
    mockStatus.storageVolumes.mockResolvedValue([low]);
    await watch.checkDisk();
    mockAlerts.clearExcept.mockClear();
    mockStatus.storageVolumes.mockResolvedValue([{ label: 'Logs', path: '/var/log/nethelper', error: 'EIO' }]);
    await watch.checkDisk();
    expect(kept('system.disk-low')).toEqual(['volume:70']);
    mockAlerts.clearExcept.mockClear();
    mockStatus.storageVolumes.mockResolvedValue([{ ...low, free: 50 * GIB }]);
    await watch.checkDisk();
    expect(kept('system.disk-low')).toEqual([]);
  });

  test('groups by filesystem', () => {
    const groups = groupVolumes([
      { label: 'A', path: '/a', dev: 1, total: 10, free: 5 },
      { label: 'B', path: '/b', dev: 1, total: 10, free: 5 },
      { label: 'C', path: '/c', dev: 2, total: 10, free: 5 },
      { label: 'D', path: '/d', error: 'nope' },
    ]);
    expect(groups.map((g) => g.labels)).toEqual([['A', 'B'], ['C']]);
  });
});

describe('scheduled work', () => {
  const job = (over) => ({
    name: 'refreshStatuses', label: 'Cloud status refresh', intervalMs: 300000, overrunAlert: true, stallAlert: true,
    overrun: 'clear', stalled: false, last: null, lastFinishedAt: null, runningSince: null, ...over,
  });

  test('an overrun streak raises; over the interval but not yet a streak is left alone; in time clears', async () => {
    mockRunStats.conditions.mockReturnValue([
      job({ overrun: 'raise', last: { durationMs: 450000, items: 900 } }),
      job({ name: 'topology', label: 'Topology collection', overrun: null }),
      job({ name: 'syncDevices', label: 'Cloud sync' }),
    ]);
    await watch.checkJobs();
    expect(raised('job.overrun')).toHaveLength(1);
    expect(raised('job.overrun')[0][1]).toMatchObject({ subjectKey: 'refreshStatuses', title: 'Cloud status refresh is running long' });
    expect(raised('job.overrun')[0][1].message).toMatch(/latest 8 min, 1\.5x/);
    expect(kept('job.overrun')).toEqual(['refreshStatuses', 'topology']);
    expect(kept('job.stalled')).toEqual([]);
  });

  test('a stalled job raises, saying whether a run is stuck or none came', async () => {
    mockRunStats.conditions.mockReturnValue([
      job({ stalled: true, lastFinishedAt: '2026-11-13T10:00:00.000Z' }),
      job({ name: 'topology', label: 'Topology collection', stalled: true, runningSince: '2026-11-13T04:00:00.000Z' }),
    ]);
    await watch.checkJobs();
    const [none, stuck] = raised('job.stalled').map(([, payload]) => payload);
    expect(none.title).toBe('Cloud status refresh has stopped running');
    expect(none.message).toMatch(/No run has finished since 2026-11-13T10:00:00.000Z; it should run every 5 min/);
    expect(stuck.message).toMatch(/A run that started at 2026-11-13T04:00:00.000Z has not finished/);
    expect(kept('job.stalled')).toEqual(['refreshStatuses', 'topology']);
  });

  test('a job that opted out raises nothing (the ping sweep has its own overrun rule; a cron has no stall check)', async () => {
    mockRunStats.conditions.mockReturnValue([
      job({ name: 'ping-sweep', overrunAlert: false, overrun: 'raise', last: { durationMs: 90000 } }),
      job({ name: 'config-backup:s1', stallAlert: false, stalled: true }),
    ]);
    await watch.checkJobs();
    expect(mockAlerts.raise).not.toHaveBeenCalled();
    // A job that is gone drops out of both keep lists, which resolves its alerts.
    expect(kept('job.overrun')).toEqual([]);
    expect(kept('job.stalled')).toEqual([]);
  });
});

describe('event loop', () => {
  const NOW = Date.parse('2026-11-13T12:00:00Z');
  const samples = (count, loopP99) => Array.from({ length: count }, (_, i) => ({ at: new Date(NOW - i * 5000).toISOString(), loopP99, intervalMs: 5000 }));

  test('judges the median of five minutes of samples, with thresholds apart', () => {
    expect(loopVerdict(samples(60, 400), { now: NOW }).verdict).toBe('raise');
    expect(loopVerdict(samples(60, 180), { now: NOW }).verdict).toBeNull();
    expect(loopVerdict(samples(60, 20), { now: NOW }).verdict).toBe('clear');
  });

  test('a few slow samples in a calm window do not raise', () => {
    const mixed = [...samples(10, 2000), ...samples(60, 20).slice(10)];
    expect(loopVerdict(mixed, { now: NOW }).verdict).toBe('clear');
  });

  test('says nothing until most of the window is sampled', () => {
    expect(loopVerdict(samples(12, 900), { now: NOW })).toMatchObject({ verdict: null, samples: 12 });
  });

  test('raises and clears the alert', async () => {
    const now = Date.now();
    const recent = (loopP99) => Array.from({ length: 60 }, (_, i) => ({ at: new Date(now - i * 5000).toISOString(), loopP99, intervalMs: 5000 }));
    mockStatus.history = recent(400);
    await watch.checkEventLoop();
    expect(raised('system.event-loop')[0][1]).toMatchObject({ subjectKey: 'backend', title: 'NetHelper is responding slowly' });
    mockStatus.history = recent(10);
    await watch.checkEventLoop();
    expect(cleared('system.event-loop')).toEqual([['system.event-loop', { subjectKey: 'backend' }]]);
  });
});

describe('database connections', () => {
  test('thresholds', () => {
    expect(dbVerdict({ connections: 86, maxConnections: 100 }).verdict).toBe('raise');
    expect(dbVerdict({ connections: 75, maxConnections: 100 }).verdict).toBeNull();
    expect(dbVerdict({ connections: 20, maxConnections: 100 }).verdict).toBe('clear');
    expect(dbVerdict({ connections: NaN, maxConnections: 100 }).verdict).toBeNull();
  });

  test('raises with the figures', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([{ connections: 95, maxConnections: 100 }]);
    await watch.checkDatabase();
    expect(raised('system.db-connections')[0][1].message).toMatch(/95 of 100 connections in use \(95%\)/);
  });
});

describe('live monitor', () => {
  test('raises only at the limit with Always devices left out', () => {
    expect(liveVerdict({ enabled: true, monitors: 200, always: 190, limit: 200 }, 230)).toEqual({ verdict: 'raise', missing: 40 });
    // At the limit, but every Always device is held (Live tabs took the rest).
    expect(liveVerdict({ enabled: true, monitors: 200, always: 150, limit: 200 }, 150).verdict).toBe('clear');
    // Below the limit a missing device is connecting or unsupported, not refused.
    expect(liveVerdict({ enabled: true, monitors: 50, always: 40, limit: 200 }, 45).verdict).toBe('clear');
    expect(liveVerdict({ enabled: false, monitors: 0, always: 0, limit: 200 }, 45).verdict).toBe('clear');
  });

  test('below the limit it clears without counting devices', async () => {
    await watch.checkLiveMonitor();
    expect(mockPrisma.device.findMany).not.toHaveBeenCalled();
    expect(cleared('live.capacity')).toHaveLength(1);
  });

  test('at the limit it says how many are left out', async () => {
    mockLive.stats.mockReturnValue({ enabled: true, monitors: 200, connected: 200, always: 200, limit: 200 });
    // 212 Always rows, 5 of which the monitor could never hold (no IP): 7 left out for capacity.
    const rows = Array.from({ length: 212 }, (_, i) => ({ id: `d${i}`, ipAddress: i < 207 ? `10.0.${Math.floor(i / 250)}.${i % 250}` : null }));
    mockPrisma.device.findMany.mockResolvedValue(rows);
    await watch.checkLiveMonitor();
    expect(raised('live.capacity')[0][1].message).toMatch(/^7 devices with Always monitor on are not being monitored/);
  });
});

test('one source failing leaves the others reporting, and nothing throws', async () => {
  mockPrisma.$queryRaw.mockRejectedValue(new Error('database is down'));
  mockStatus.storageVolumes.mockResolvedValue([{ label: 'Logs', path: '/l', dev: 1, total: 100 * GIB, free: GIB }]);
  await expect(watch.check()).resolves.toBeUndefined();
  expect(raised('system.disk-low')).toHaveLength(1);
  expect(raised('system.db-connections')).toHaveLength(0);
  expect(cleared('system.db-connections')).toHaveLength(0);
  expect(require('../../src/utils/logger').warn).toHaveBeenCalledWith(expect.stringMatching(/database check failed: database is down/));
});

test('the rules exist', () => {
  const { ALERT_RULES } = jest.requireActual('../../src/constants/alert-rules');
  for (const key of ['job.overrun', 'job.stalled', 'system.disk-low', 'system.event-loop', 'system.db-connections', 'live.capacity']) {
    expect(ALERT_RULES[key]).toMatchObject({ severity: 'warning', settleSeconds: 0 });
  }
});
