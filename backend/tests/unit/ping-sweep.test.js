/**
 * The ping sweep: a pool (one silent device holds one slot, not a batch), a
 * single attempt for a device already offline, and the live monitor told when
 * a device stops or starts answering.
 */
const mockPrisma = {
  device: {
    findMany: jest.fn(async () => []),
    findUnique: jest.fn(async () => ({ pingSuccessRate: 50 })),
    update: jest.fn(async () => ({})),
    groupBy: jest.fn(async () => []),
  },
  deviceEvent: {
    findFirst: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => ({ id: 'e1', occurredAt: new Date(), ...data })),
  },
};
// NetHelper's own network is up unless a test says otherwise.
jest.mock('../../src/services/own-network.service', () => ({ check: jest.fn(async () => false), recheck: jest.fn(async () => false), isLost: jest.fn(() => false) }));
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: jest.fn() }) }));
jest.mock('../../src/services/live/state-monitor.service', () => ({ reachabilityChanged: jest.fn(async () => {}) }));

const alertService = require('../../src/services/alert.service');
const stateMonitor = require('../../src/services/live/state-monitor.service');
const pingMonitor = require('../../src/services/ping-monitor.service');

const dev = (n, over) => ({
  id: `d${n}`, name: `D${n}`, ipAddress: `10.0.0.${n}`, managementMode: 'direct', cloudStatus: null,
  pingStatus: 'online', consecutiveFailures: 0, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  pingMonitor.history.clear();
  pingMonitor.lastMissRate = 0;
  pingMonitor.lastScheduledStart = null;
});
afterEach(() => {
  jest.restoreAllMocks();
  // Close the batch window the test opened, or its timer fires after Jest tears down.
  require('../../src/utils/status-broadcast').reset();
});

describe('pingDeviceWithRetries', () => {
  test('stops at the first reply, and sends no more than the attempts it was given', async () => {
    const probe = jest.spyOn(pingMonitor, 'pingDevice').mockResolvedValue({ alive: false, time: null });
    await pingMonitor.pingDeviceWithRetries('10.0.0.1', { attempts: 1 });
    expect(probe).toHaveBeenCalledTimes(1);

    probe.mockClear();
    probe.mockResolvedValue({ alive: true, time: 2 });
    expect(await pingMonitor.pingDeviceWithRetries('10.0.0.1')).toEqual({ alive: true, time: 2 });
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('the sweep', () => {
  test('with nothing to ping it still counts as a finished run (no false "stopped" alert)', async () => {
    const runStats = require('../../src/services/run-stats');
    const before = runStats.job('ping-sweep').lastFinishedAt;
    mockPrisma.device.findMany.mockResolvedValueOnce([]);
    await pingMonitor.checkAllDevices();
    const job = runStats.job('ping-sweep');
    expect(job.lastFinishedAt).not.toBe(before);
    expect(job.history.last()).toMatchObject({ durationMs: 0, items: 0, ok: true });
  });

  test('a device already offline is pinged once, the others get the retries', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([
      dev(1, { pingStatus: 'offline', consecutiveFailures: 9 }), dev(2), dev(3, { pingStatus: 'warning', consecutiveFailures: 1 }), dev(4, { pingStatus: null }),
    ]);
    const pinged = jest.spyOn(pingMonitor, 'pingDeviceWithRetries').mockResolvedValue({ alive: true, time: 1 });

    await pingMonitor.checkAllDevices();

    const attempts = Object.fromEntries(pinged.mock.calls.map(([ip, options]) => [ip, options.attempts]));
    expect(attempts).toEqual({ '10.0.0.1': 1, '10.0.0.2': 3, '10.0.0.3': 3, '10.0.0.4': 3 });
  });

  test('one silent device holds one slot: the rest of the fleet is done before it gives up', async () => {
    const devices = Array.from({ length: 50 }, (_, i) => dev(i + 1));
    mockPrisma.device.findMany.mockResolvedValueOnce(devices);
    let release;
    const silent = new Promise((resolve) => { release = () => resolve({ alive: false, time: null }); });
    const pinged = jest.spyOn(pingMonitor, 'pingDeviceWithRetries')
      .mockImplementation((ip) => (ip === '10.0.0.1' ? silent : Promise.resolve({ alive: true, time: 1 })));

    const sweep = pingMonitor.checkAllDevices();
    // Let the 49 that answer run to completion while the first is still waiting
    for (let i = 0; i < 500 && pingMonitor.getStats().lastCheck.successful < 49; i += 1) await new Promise(setImmediate);

    expect(pingMonitor.getStats().lastCheck.successful).toBe(49);
    expect(pinged).toHaveBeenCalledTimes(50);
    release();
    await sweep;
    expect(pingMonitor.getStats().lastCheck).toMatchObject({ total: 50, successful: 49, failed: 1 });
  });

  test('never more pings at once than the configured concurrency', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce(Array.from({ length: 60 }, (_, i) => dev(i + 1)));
    let running = 0;
    let peak = 0;
    jest.spyOn(pingMonitor, 'pingDeviceWithRetries').mockImplementation(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise(setImmediate);
      running -= 1;
      return { alive: true, time: 1 };
    });

    await pingMonitor.checkAllDevices();
    expect(peak).toBe(pingMonitor.getStats().config.concurrency);
  });

  test('every check goes to the hourly history, offline when it left the device offline', async () => {
    const pingRollup = require('../../src/services/ping-rollup.service');
    const record = jest.spyOn(pingRollup, 'record').mockImplementation(() => {});
    mockPrisma.device.findMany.mockResolvedValueOnce([dev(1), dev(2, { pingStatus: 'offline', consecutiveFailures: 5 })]);
    jest.spyOn(pingMonitor, 'pingDeviceWithRetries').mockImplementation(async (ip) => (ip === '10.0.0.1'
      ? { alive: true, time: 4 } : { alive: false, time: null }));

    await pingMonitor.checkAllDevices();
    expect(record).toHaveBeenCalledWith('d1', { alive: true, time: 4, offline: false });
    expect(record).toHaveBeenCalledWith('d2', { alive: false, time: null, offline: true });
  });
});

describe('telling the live monitor', () => {
  test('on reaching offline and on coming back, not on a missed check', async () => {
    await pingMonitor.updateDeviceStatus('d1', 'D1', false, null, 0, 'online'); // online -> warning
    expect(stateMonitor.reachabilityChanged).not.toHaveBeenCalled();

    await pingMonitor.updateDeviceStatus('d1', 'D1', false, null, 2, 'warning'); // -> offline
    expect(stateMonitor.reachabilityChanged).toHaveBeenLastCalledWith('d1', false);

    await pingMonitor.updateDeviceStatus('d1', 'D1', true, 3, 3, 'offline'); // -> online
    expect(stateMonitor.reachabilityChanged).toHaveBeenLastCalledWith('d1', true);

    await pingMonitor.updateDeviceStatus('d1', 'D1', true, 3, 0, 'online'); // unchanged
    expect(stateMonitor.reachabilityChanged).toHaveBeenCalledTimes(2);
  });
});

/**
 * Whole sweeps on a fake clock: a silent device takes its timeout, one that
 * answers takes nothing. Returns how long the sweep took.
 */
async function timedSweep(devices, silent) {
  mockPrisma.device.findMany.mockResolvedValueOnce(devices);
  jest.spyOn(pingMonitor, 'updateDeviceStatus').mockResolvedValue();
  const probe = jest.spyOn(pingMonitor, 'pingDevice').mockImplementation((ip, timeout) => (silent.has(ip)
    ? new Promise((resolve) => setTimeout(() => resolve({ alive: false, time: null }), timeout * 1000))
    : Promise.resolve({ alive: true, time: 1 })));
  const started = Date.now();
  let done = false;
  const sweep = pingMonitor.checkAllDevices().then(() => { done = true; });
  while (!done) await jest.advanceTimersByTimeAsync(250);
  await sweep;
  return { tookMs: Date.now() - started, probe, record: pingMonitor.history.last() };
}
const fleet = (n, over) => Array.from({ length: n }, (_, i) => dev(i + 1, { ipAddress: `10.${Math.floor(i / 250)}.0.${i % 250}`, ...over }));
const ips = (devices) => new Set(devices.map((d) => d.ipAddress));

describe('a sweep that would not finish in time loosens its rules', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }));
  afterEach(() => jest.useRealTimers());

  test('a few silent devices get every attempt', async () => {
    const devices = fleet(200);
    const silent = ips(devices.slice(0, 10));
    const { tookMs, probe, record } = await timedSweep(devices, silent);
    expect(record.mode).toBe('normal');
    expect(probe.mock.calls.filter(([ip]) => ip === devices[0].ipAddress)).toHaveLength(3);
    expect(tookMs).toBeLessThan(10000);
    expect(record).toMatchObject({ total: 200, answered: 190, missed: 10, overrun: false });
  });

  test('600 devices going silent together: 4 minutes at the fixed rules, inside the interval now', async () => {
    const devices = fleet(800);
    const silent = ips(devices.slice(0, 600));
    const { tookMs, record, probe } = await timedSweep(devices, silent);
    expect(record.mode).not.toBe('normal');
    expect(tookMs).toBeLessThan(60000);
    expect(record.overrun).toBe(false);
    // Every device was still pinged, and the 200 that are up were seen up
    expect(new Set(probe.mock.calls.map(([ip]) => ip)).size).toBe(800);
    expect(record).toMatchObject({ answered: 200, missed: 600 });
    expect(pingMonitor.lastMissRate).toBeGreaterThan(0.7);
  });

  test('a device already being pinged gives up early once the rules tighten', async () => {
    const devices = fleet(600);
    const { probe } = await timedSweep(devices, ips(devices));
    const pings = (device) => probe.mock.calls.filter(([ip]) => ip === device.ipAddress).length;
    // The first 20 started under the normal rules (3 attempts). By the time the
    // 20th reports, the outage is plain and it stops after one; the very first
    // had only its own result to go on, and still stops short of three.
    expect(pings(devices[19])).toBe(1);
    expect(pings(devices[0])).toBeLessThan(3);
  });

  test('never more pings at once than the maximum, even at the floor', async () => {
    const devices = fleet(3000);
    mockPrisma.device.findMany.mockResolvedValueOnce(devices);
    jest.spyOn(pingMonitor, 'updateDeviceStatus').mockResolvedValue();
    let running = 0;
    let peak = 0;
    jest.spyOn(pingMonitor, 'pingDevice').mockImplementation((ip, timeout) => {
      running += 1;
      peak = Math.max(peak, running);
      return new Promise((resolve) => setTimeout(() => { running -= 1; resolve({ alive: false, time: null }); }, timeout * 1000));
    });
    let done = false;
    const sweep = pingMonitor.checkAllDevices().then(() => { done = true; });
    while (!done) await jest.advanceTimersByTimeAsync(500);
    await sweep;
    expect(peak).toBe(pingMonitor.getStats().config.maxConcurrency);
    expect(pingMonitor.history.last()).toMatchObject({ mode: 'fast+', overrun: true });
  });

  test('with adaptive off the rules stay, and the sweep runs long', async () => {
    pingMonitor.config.adaptive = false;
    try {
      const devices = fleet(300);
      const { tookMs, record } = await timedSweep(devices, ips(devices));
      expect(record.mode).toBe('normal');
      expect(tookMs).toBeGreaterThan(100000);
      expect(record.overrun).toBe(true);
    } finally {
      pingMonitor.config.adaptive = true;
    }
  });
});

describe('the monitor\'s own alerts', () => {
  const finish = (durationMs, over = {}) => {
    pingMonitor.lastCheckStats = { total: 900, successful: 100, failed: 800, notPinged: 0, durationMs };
    return pingMonitor.recordSweep({ startedAt: new Date(), manual: false, knownOffline: 800, mode: 'fast+', ...over });
  };

  test('running long opens after three sweeps over the interval and clears on one inside it', () => {
    finish(70000);
    finish(70000);
    expect(alertService.raise).not.toHaveBeenCalled();
    finish(90000);
    expect(alertService.raise).toHaveBeenCalledWith('ping.sweep-overrun',
      expect.objectContaining({ subjectKey: 'ping-monitor', title: 'Ping sweeps are running long' }), { bump: false });
    expect(alertService.raise.mock.calls[0][1].message).toContain('1.5x later');

    finish(20000);
    expect(alertService.clear).toHaveBeenCalledWith('ping.sweep-overrun', { subjectKey: 'ping-monitor' });
  });

  test('near capacity needs six hours of history, then names the offline devices', () => {
    const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
    for (let m = 200; m > 0; m -= 1) pingMonitor.history.add({ at: at(m), utilization: 0.8, mode: 'normal', overrun: false });
    finish(48000, { mode: 'normal', knownOffline: 450 });
    expect(alertService.raise).not.toHaveBeenCalled();

    pingMonitor.history.clear();
    for (let m = 361; m > 0; m -= 1) pingMonitor.history.add({ at: at(m), utilization: 0.8, mode: 'normal', overrun: false });
    finish(48000, { mode: 'normal', knownOffline: 450 });
    const [rule, payload] = alertService.raise.mock.calls[0];
    expect(rule).toBe('ping.capacity');
    expect(payload.message).toContain('80% of its 60 s interval');
    expect(payload.message).toContain('450 devices that are already offline');
  });

  test('a scheduled sweep that starts after its slot is late; a manual one is not measured', () => {
    jest.useFakeTimers({ now: new Date('2026-11-13T12:00:00Z') });
    try {
      expect(finish(1000).lateMs).toBeNull();
      jest.setSystemTime(new Date('2026-11-13T12:01:30Z'));
      expect(finish(1000).lateMs).toBe(30000);
      jest.setSystemTime(new Date('2026-11-13T12:01:40Z'));
      expect(finish(1000, { manual: true }).lateMs).toBeNull();
      jest.setSystemTime(new Date('2026-11-13T12:02:30Z'));
      expect(finish(1000).lateMs).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('stats for System Status', () => {
  test('device counts, headroom and trend from two grouped counts', async () => {
    mockPrisma.device.groupBy
      .mockResolvedValueOnce([
        { pingStatus: 'online', type: 'switch', _count: { _all: 40 } },
        { pingStatus: 'offline', type: 'endpoint', _count: { _all: 30 } },
        { pingStatus: 'online', type: 'endpoint', _count: { _all: 25 } },
        { pingStatus: null, type: 'ap', _count: { _all: 5 } },
        // Ping turned off: counted apart, never in the sweep's totals
        { pingStatus: null, type: 'switch', pingEnabled: false, _count: { _all: 7 } },
      ])
      .mockResolvedValueOnce([{ type: 'endpoint', _count: { _all: 12 } }, { type: 'switch', _count: { _all: 3 } }]);
    const result = await pingMonitor.stats();
    expect(result.devices).toEqual({ total: 100, online: 65, warning: 0, offline: 30, unknown: 5, watched: 55, watchedOffline: 30, turnedOff: 7 });
    expect(mockPrisma.device.groupBy.mock.calls[1][0].where.pingEnabled).toBe(true);
    expect(result.headroom).toEqual({ outageNormal: 150, outageFast: 2400, standingOffline: 600 });
    expect(result.standingOfflineMs).toBe(3000);
    expect(result.trend).toMatchObject({ added: 15, addedWatched: 12 });
    expect(result).toMatchObject({ enabled: true, last: null, running: null, overruns: 0, capacity: { ready: false } });
  });
});

describe('when NetHelper itself has no network', () => {
  const ownNetwork = require('../../src/services/own-network.service');
  const runStats = require('../../src/services/run-stats');
  const deviceUpdates = () => mockPrisma.device.update.mock.calls.length;

  test('nobody is pinged, counted or marked, and the run still counts as made', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([dev(1), dev(2, { pingStatus: 'warning', consecutiveFailures: 2 })]);
    ownNetwork.check.mockResolvedValueOnce(true);
    const probe = jest.spyOn(pingMonitor, 'pingDevice');
    const before = runStats.job('ping-sweep').lastFinishedAt;
    await pingMonitor.checkAllDevices();
    expect(ownNetwork.check).toHaveBeenCalledWith(['10.0.0.1', '10.0.0.2']);
    expect(probe).not.toHaveBeenCalled();
    expect(deviceUpdates()).toBe(0);
    expect(alertService.raise).not.toHaveBeenCalled();
    expect(pingMonitor.history.records).toHaveLength(0);
    expect(runStats.job('ping-sweep').lastFinishedAt).not.toBe(before);
    expect(pingMonitor.lastCheckStats).toMatchObject({ noNetwork: true, failed: 0, notPinged: 2 });
  });

  test('lost during a sweep: silence is not held against the devices, and the sweep stops', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce(Array.from({ length: 60 }, (_, i) => dev(i + 1, { pingStatus: 'offline', consecutiveFailures: 9 })));
    ownNetwork.recheck.mockResolvedValue(true);
    const probe = jest.spyOn(pingMonitor, 'pingDevice').mockResolvedValue({ alive: false, time: null });
    await pingMonitor.checkAllDevices();
    ownNetwork.recheck.mockResolvedValue(false);
    expect(probe.mock.calls.length).toBeLessThanOrEqual(pingMonitor.config.maxConcurrency);
    expect(deviceUpdates()).toBe(0);
    expect(pingMonitor.history.records).toHaveLength(0);
  });
});
