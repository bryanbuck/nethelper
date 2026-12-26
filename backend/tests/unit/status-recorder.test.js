/**
 * reports/status-recorder.service: seconds in each displayed status per device
 * and day. The status is effectiveStatus(), the one the dashboard shows.
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }));
let mockZone = 'UTC';
jest.mock('../../src/services/reports/report-config.service', () => ({ timeZone: jest.fn(async () => mockZone) }));
const mockPrisma = { device: { findMany: jest.fn() }, $queryRaw: jest.fn(), $executeRaw: jest.fn() };
// NetHelper's own network is up unless a test says otherwise.
jest.mock('../../src/services/own-network.service', () => ({ check: jest.fn(async () => false), recheck: jest.fn(async () => false), isLost: jest.fn(() => false) }));
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
const mockBackfill = { run: jest.fn(async () => ({ days: 0 })) };
jest.mock('../../src/services/reports/status-backfill', () => mockBackfill);

const logger = require('../../src/utils/logger');
const { effectiveStatus } = require('../../src/utils/device-status');
const { StatusRecorderService, TICK_MS, MAX_GAP_MS } = require('../../src/services/reports/status-recorder.service');

const T0 = Date.parse('2026-12-22T12:00:00Z');
const device = (extra) => ({
  id: 'd1', name: 'sw1', type: 'switch', vendor: 'aruba', model: '6300M', location: ' HQ ', managementMode: 'direct', pingStatus: 'online', cloudStatus: 'offline', checkStatus: null, ...extra,
});
let service;
let written;
const show = (...devices) => mockPrisma.device.findMany.mockResolvedValue(devices);
const rowOf = (id = 'd1') => service.devices.get(id).row;

beforeEach(() => {
  jest.clearAllMocks();
  mockZone = 'UTC';
  written = [];
  mockPrisma.$queryRaw.mockResolvedValue([]);
  service = new StatusRecorderService();
  jest.spyOn(service, 'write').mockImplementation(async (rows) => { written.push(...rows); return rows.length; });
});

describe('agrees with the dashboard', () => {
  const pings = ['online', 'offline', 'warning', null];
  const combos = ['cloud', 'direct'].flatMap((managementMode) => ['online', 'offline', 'warning'].flatMap((cloudStatus) => pings.flatMap((pingStatus) => ['online', 'offline', 'warning', null]
    .map((checkStatus) => ({ managementMode, cloudStatus, pingStatus, checkStatus })))));

  it('credits every ping, cloud and check combination to the status shown', async () => {
    const devices = combos.map((c, i) => device({ id: `d${i}`, ...c }));
    show(...devices);
    await service.tick(T0);
    await service.tick(T0 + TICK_MS);
    for (const d of devices) {
      const row = rowOf(d.id);
      const shown = effectiveStatus(d);
      const credited = ['online', 'warning', 'offline', 'maintenance'].filter((s) => row[s]);
      expect({ d, credited }).toEqual({ d, credited: shown === 'unknown' ? [] : [shown] });
    }
  });

  it('a device its cloud reports online but ping cannot reach is warning, not offline', async () => {
    show(device({ managementMode: 'cloud', cloudStatus: 'online', pingStatus: 'offline' }));
    await service.tick(T0);
    await service.tick(T0 + TICK_MS);
    expect(rowOf()).toMatchObject({ warning: TICK_MS, offline: 0, outages: 0 });
  });
});

describe('time', () => {
  it('goes to the status at the start of each minute', async () => {
    show(device());
    await service.tick(T0);
    show(device({ pingStatus: 'offline' }));
    await service.tick(T0 + TICK_MS);
    show(device());
    await service.tick(T0 + 2 * TICK_MS);
    expect(rowOf()).toMatchObject({ online: TICK_MS, offline: TICK_MS, outages: 1, longestOutage: TICK_MS, site: 'HQ' });
  });

  it('is not credited across a gap NetHelper cannot account for', async () => {
    show(device());
    await service.tick(T0);
    await service.tick(T0 + MAX_GAP_MS + 1);
    expect(rowOf().online).toBe(0);
    await service.tick(T0 + MAX_GAP_MS + 1 + TICK_MS);
    expect(rowOf().online).toBe(TICK_MS);
  });

  it('already offline when first observed is offline time, not an outage; the next one counts', async () => {
    const [up, down] = [device(), device({ pingStatus: 'offline' })];
    for (const [i, d] of [down, down, up, down].entries()) {
      show(d);
      await service.tick(T0 + i * TICK_MS); // eslint-disable-line no-await-in-loop
      if (i === 1) expect(rowOf()).toMatchObject({ offline: TICK_MS, outages: 0, longestOutage: TICK_MS });
    }
    expect(rowOf().outages).toBe(1);
  });

  it('a device nothing had observed yet, then found offline, is not an outage', async () => {
    show(device({ pingStatus: null }));
    await service.tick(T0);
    show(device({ pingStatus: 'offline' }));
    await service.tick(T0 + TICK_MS);
    expect(rowOf()).toMatchObject({ outages: 0, lastStatus: 'offline' });
  });

  it('is split at midnight in the report time zone; an outage goes on and is counted once', async () => {
    mockZone = 'America/New_York';
    const midnight = Date.parse('2026-12-22T05:00:00Z');
    show(device());
    await service.tick(midnight - 120000);
    show(device({ pingStatus: 'offline' }));
    await service.tick(midnight - 90000);
    await service.tick(midnight - 30000);
    await service.tick(midnight + 30000);
    await service.flush();
    const [before, after] = ['2026-12-21', '2026-12-22'].map((day) => written.find((r) => r.day === day));
    expect(before).toMatchObject({ offline: 90000, outages: 1, longestOutage: 90000 });
    expect(after).toMatchObject({ offline: 30000, outages: 0, longestOutage: 120000 });
  });

  it('a time zone moved west goes on filling the day it had', async () => {
    mockZone = 'Asia/Tokyo';
    show(device());
    await service.tick(Date.parse('2026-12-22T16:00:00Z')); // the 23rd in Tokyo
    mockZone = 'UTC';
    await service.tick(Date.parse('2026-12-22T16:01:00Z'));
    expect(rowOf()).toMatchObject({ day: '2026-12-23', online: TICK_MS });
    expect(service.finished).toEqual([]);
  });
});

describe('restart', () => {
  const stored = (extra) => [{
    deviceId: 'd1', day: new Date('2026-12-22T00:00:00Z'), online: 100, warning: 0, offline: 50, maintenance: 0, outages: 1, longestOutage: 50, runningOutage: 50, lastStatus: 'offline', ...extra,
  }];

  it('carries on from the stored day, and an outage still open is the same one', async () => {
    mockPrisma.$queryRaw.mockResolvedValue(stored());
    show(device({ pingStatus: 'offline' }));
    await service.tick(T0);
    await service.tick(T0 + TICK_MS);
    expect(rowOf()).toMatchObject({ online: 100000, offline: 110000, outages: 1, longestOutage: 110000 });
  });

  it('counts a new outage when the last known status was not offline', async () => {
    mockPrisma.$queryRaw.mockResolvedValue(stored({ lastStatus: 'online', runningOutage: 0 }));
    show(device({ pingStatus: 'offline' }));
    await service.tick(T0);
    expect(rowOf().outages).toBe(2);
  });
});

describe('writing', () => {
  it('keeps rows a failed write returned, also when midnight passed meanwhile', async () => {
    const midnight = Date.parse('2026-12-23T00:00:00Z');
    show(device());
    await service.tick(midnight - TICK_MS);
    let fail;
    service.write.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const flushing = service.flush();
    await service.tick(midnight + 1000);
    fail(new Error('down'));
    await flushing;
    await service.flush();
    expect(written.map((r) => r.day).sort()).toEqual(['2026-12-22', '2026-12-23']);
  });

  it('writes only what changed, and what a deleted device had', async () => {
    show(device());
    await service.tick(T0);
    await service.flush();
    written = [];
    expect(await service.flush()).toEqual({ written: 0 });
    await service.tick(T0 + TICK_MS);
    show();
    await service.tick(T0 + 2 * TICK_MS);
    await service.flush();
    expect(written).toEqual([expect.objectContaining({ deviceId: 'd1', online: TICK_MS })]);
    expect(service.devices.size).toBe(0);
  });

  it('never records a merged-away device again', async () => {
    show(device(), device({ id: 'dup' }));
    await service.tick(T0);
    service.forgetMerged(['dup'], 'd1');
    await service.tick(T0 + TICK_MS);
    await service.flush();
    expect(written.some((r) => r.deviceId === 'dup')).toBe(false);
  });

  it('a database outage is logged once and never throws', async () => {
    mockPrisma.device.findMany.mockRejectedValue(new Error('down'));
    await service.run(T0);
    await service.run(T0 + TICK_MS);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

it('fills in earlier days once the first day is recorded', async () => {
  show(device());
  mockBackfill.run.mockImplementationOnce(async () => { expect(written).toHaveLength(1); return { days: 0 }; });
  service.start();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  expect(mockBackfill.run).toHaveBeenCalledTimes(1);
  await expect(mockBackfill.run.mock.results[0].value).resolves.toEqual({ days: 0 });
  await service.stop();
});

describe('STATUS_HISTORY_ENABLED=false', () => {
  beforeEach(() => { process.env.STATUS_HISTORY_ENABLED = 'false'; });
  afterEach(() => { delete process.env.STATUS_HISTORY_ENABLED; });
  it('reads and writes nothing from start to stop', async () => {
    service.start();
    await service.stop();
    expect(service.timer).toBeNull();
    expect(mockPrisma.device.findMany).not.toHaveBeenCalled();
    expect(mockBackfill.run).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });
});

describe('while NetHelper itself has no network', () => {
  const ownNetwork = require('../../src/services/own-network.service');

  it('credits nothing, and going on afterwards starts no outage', async () => {
    show(device({ ipAddress: '10.0.0.1' }), device({ id: 'd2', pingStatus: 'offline', ipAddress: '10.0.0.2' }));
    await service.tick(T0);
    ownNetwork.check.mockResolvedValue(true);
    await service.tick(T0 + TICK_MS); // the minute before it was noticed
    await service.tick(T0 + 2 * TICK_MS);
    await service.tick(T0 + 3 * TICK_MS);
    ownNetwork.check.mockResolvedValue(false);
    await service.tick(T0 + 4 * TICK_MS);
    await service.tick(T0 + 5 * TICK_MS);
    expect(ownNetwork.check).toHaveBeenCalledWith(['10.0.0.1', '10.0.0.2']);
    expect(rowOf()).toMatchObject({ online: 2 * TICK_MS, offline: 0, outages: 0 });
    expect(rowOf('d2')).toMatchObject({ offline: 2 * TICK_MS, outages: 0 });
  });
});
