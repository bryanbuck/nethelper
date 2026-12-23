/** Reports: periods, filters, the figures' arithmetic, firmware and backup rules. */
const mockPrisma = {};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
const {
  resolvePeriod, readFilters, percent, ReportError,
} = require('../../src/services/reports/report-common');
const availability = require('../../src/services/reports/availability.report');
const { firmwareByModel } = require('../../src/services/reports/inventory.report');
const { backupObstacle, coverageHeadline } = require('../../src/services/reports/config-protection.report');

const { figures, coverageNotes, offlineThroughout } = availability;

const NOW = Date.parse('2026-12-22T12:00:00Z');

describe('resolvePeriod', () => {
  const of = (name, tz = 'UTC', now = NOW) => { const { from, to } = resolvePeriod(name, tz, now); return [from, to]; };
  it('rolling periods include today and end now', () => {
    expect(of('7d')).toEqual(['2026-12-16', '2026-12-22']);
    expect(of(undefined)).toEqual(['2026-11-23', '2026-12-22']);
    expect(resolvePeriod('7d', 'UTC', NOW).endMs).toBe(NOW);
  });
  it('months are whole, the current one up to today, in the report time zone', () => {
    expect(of('this-month')).toEqual(['2026-12-01', '2026-12-22']);
    expect(of('last-month')).toEqual(['2026-11-01', '2026-11-30']);
    expect(of('2026-02')).toEqual(['2026-02-01', '2026-02-28']);
    expect(of('last-month', 'America/New_York', Date.parse('2026-12-01T02:00:00Z'))).toEqual(['2026-10-01', '2026-10-31']);
    expect(resolvePeriod('2026-11', 'UTC', NOW)).toMatchObject({ label: 'November 2026', endMs: Date.parse('2026-12-01T00:00:00Z') });
  });
  it.each(['2027-01', '2026-13', 'year', 'constructor'])('refuses %s', (name) => {
    expect(() => resolvePeriod(name, 'UTC', NOW)).toThrow(ReportError);
  });
});

test('filters are checked', () => {
  expect(readFilters({})).toEqual({ site: null, group: null, vendor: null, class: 'network' });
  for (const bad of [{ vendor: 'acme' }, { group: 'x' }, { class: 'all' }, { site: ['a', 'b'] }]) expect(() => readFilters(bad)).toThrow(ReportError);
});

describe('figures', () => {
  const sums = { online: 900, warning: 50, offline: 30, maintenance: 0, outages: 2, longestOutage: 500 };
  it('every second of the period is in exactly one part', () => {
    const f = figures(sums, 1000);
    expect(Object.values(f.shares).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(f).toMatchObject({ notMeasured: 20, availability: 96.77, longestOutage: 30 });
  });
  it('is unknown, not 0 or 100, with nothing measured', () => {
    expect(figures({ ...sums, online: 0, offline: 0 }, 1000).availability).toBeNull();
  });
  it('100% means no time offline at all', () => {
    expect(percent(999999, 1000000)).toBe(99.99);
    expect(percent(1000000, 1000000)).toBe(100);
    expect(percent(29, 100)).toBe(29);
  });
});

test('firmware: models with several versions first, a missing version counted apart', () => {
  const d = (model, firmwareVersion) => ({ vendor: 'aruba', type: 'switch', model, firmwareVersion });
  const [first, second] = firmwareByModel([d('A', '1.0'), d('B', '1.9'), d('B', '1.10'), d('B', '1.10'), d('B', null)]);
  expect(first).toMatchObject({ model: 'B', devices: 4, versions: 2, mostUsed: '1.10 (2)', others: '1.9 (1)', unknown: 1 });
  expect(second).toMatchObject({ model: 'A', versions: 1, others: null });
});

describe('backupObstacle', () => {
  const cloud = (provider, extra) => ({ type: 'switch', managementMode: 'cloud', cloudIntegration: { provider }, ...extra });
  it.each([
    ['a Mist AP', cloud('juniper_mist', { type: 'access_point', vendor: 'juniper' }), 'unsupported'],
    ['a Mist switch', cloud('juniper_mist', { vendor: 'juniper', platform: 'junos' }), null],
    ['a Central AP', cloud('aruba_central', { type: 'access_point', vendor: 'aruba' }), 'unsupported'],
    ['a Central AOS-S', cloud('aruba_central', { vendor: 'aruba', platform: 'aos-s', ipAddress: '10.0.0.1' }), expect.stringMatching(/SSH/)],
    ['a Central AOS-CX with a credential', cloud('aruba_central', { vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.1', apiCredentialId: 'c' }), null],
    ['a Central AOS-CX without one', cloud('aruba_central', { vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.1' }), 'No credential linked'],
    ['a direct switch without an address', { type: 'switch', vendor: 'cisco', platform: 'ios-xe', managementMode: 'direct' }, 'No IP address'],
  ])('%s', (_name, device, expected) => expect(backupObstacle(device)).toEqual(expected));

  it('coverage leaves devices that cannot be backed up out, and has no value with none left', () => {
    expect(coverageHeadline({ current: [1], expected: [1, 2] }).value).toBe(50);
    expect(coverageHeadline({ current: [], expected: [] }).value).toBeNull();
  });
});

describe('coverage notes', () => {
  const period = { from: '2026-11-01', to: '2026-11-30' };
  const notes = (over) => coverageNotes({ from: null, recordedFrom: null, devices: [], away: [], days: [], ...over }, period).join(' ');
  it('nothing recorded ever, and nothing in this period, are told apart', () => {
    expect(notes({})).toMatch(/No availability has been recorded yet/);
    expect(notes({ recordedFrom: '2026-12-22' })).toMatch(/since 2026-12-22; there is none for this period/);
  });
  it('a period that began before recording says where the figures start', () => {
    expect(notes({ from: '2026-11-10' })).toMatch(/no availability before 2026-11-10, so this report starts there/);
    expect(notes({ from: '2026-11-01' })).not.toMatch(/starts there/);
  });
  it('recording turned off is said, with and without stored days', () => {
    process.env.STATUS_HISTORY_ENABLED = 'false';
    try {
      expect(notes({})).toMatch(/^No availability is recorded: recording is turned off/);
      expect(notes({ from: '2026-11-01' })).toMatch(/Recording is turned off on the server/);
    } finally {
      delete process.env.STATUS_HISTORY_ENABLED;
    }
  });
  it('estimated days are named, recorded ones are not', () => {
    const days = [{ day: '2026-11-01', estimated: true }, { day: '2026-11-02', estimated: true }, { day: '2026-11-03', estimated: false }];
    expect(notes({ from: '2026-11-01', days })).toMatch(/2026-11-01 to 2026-11-02 are estimated/);
    expect(notes({ from: '2026-11-01', days: days.slice(2) })).not.toMatch(/estimated/);
  });
  it('devices no longer in the inventory are counted', () => {
    expect(notes({ from: '2026-11-01', devices: [{ device: { id: null } }, { device: { id: 'a' } }] })).toMatch(/Includes 1 device no longer/);
  });
});

describe('devices offline throughout', () => {
  const DAY = 86400;
  const sums = (over) => ({
    online: 0, warning: 0, offline: 0, maintenance: 0, outages: 0, longestOutage: 0, ...over,
  });
  it.each([
    ['offline all along', { offline: 7 * DAY }, true],
    ['an address that answered ping for an hour while the cloud said offline', { offline: 7 * DAY, warning: 3600, outages: 1 }, true],
    ['online for a minute', { offline: 7 * DAY, online: 60 }, false],
    ['an outage early in the month', { offline: 2 * DAY }, false],
    ['online in the cloud, out of reach from here', { offline: 3 * DAY, warning: 4 * DAY }, false],
    ['nothing measured', {}, false],
  ])('%s', (_name, over, expected) => expect(offlineThroughout(sums(over))).toBe(expected));

  describe('in the report', () => {
    const period = resolvePeriod('2026-11', 'UTC', NOW);
    const part = (deviceId, site, over) => ({ deviceId, site, type: 'switch', name: deviceId, lastDay: '2026-11-30', ...sums(over) });
    const arrange = (parts, dayRows) => {
      const answers = [[{ first: '2026-11-01' }], parts, dayRows];
      Object.assign(mockPrisma, {
        $queryRaw: jest.fn(() => Promise.resolve(answers.shift())),
        $executeRaw: jest.fn(() => Promise.resolve()),
        $transaction: (list) => Promise.all(list),
        device: { findMany: async () => [{ id: 'up', lastSeen: null }, { id: 'spare', lastSeen: new Date('2026-05-22T08:00:00Z') }, { id: 'never', lastSeen: null }] },
      });
      return availability.build({ period, filters: readFilters({}) });
    };
    const table = (report, key) => report.tables.find((t) => t.key === key).rows;
    const value = (report, key) => report.headline.find((h) => h.key === key).value;
    afterEach(() => Object.keys(mockPrisma).forEach((k) => delete mockPrisma[k]));

    it('they are listed apart, counted, and in no other figure', async () => {
      const report = await arrange(
        [part('up', 'HQ', { online: 27 * DAY, offline: 3 * DAY, outages: 1 }), part('spare', 'HQ', { offline: 30 * DAY }), part('never', 'Attic', { offline: 30 * DAY })],
        [{ day: '2026-11-01', away: false, estimated: false, ...sums({ online: DAY }) }, { day: '2026-11-01', away: true, estimated: true, ...sums({ offline: 2 * DAY }) }],
      );
      expect(value(report, 'availability')).toBe(90);
      expect(value(report, 'offline')).toBe(3 * DAY);
      expect(value(report, 'away')).toBe(2);
      expect(report.headline[0].detail).toBe('1 device, without 2 offline throughout');
      expect(table(report, 'sites')).toEqual([expect.objectContaining({ label: 'HQ', devices: 1, availability: 90 })]);
      expect(table(report, 'devices').map((r) => r.device.name)).toEqual(['up']);
      expect(table(report, 'away').map((r) => [r.device.name, r.lastSeen])).toEqual([['never', null], ['spare', '2026-05-22T08:00:00.000Z']]);
      expect(report.series[0].points).toEqual([expect.objectContaining({ availability: 100, estimated: true, shares: expect.objectContaining({ offline: 0, notMeasured: 0 }) })]);
      expect(report.notes.join(' ')).toMatch(/2 devices offline throughout are listed apart and left out/);
    });

    it('with nothing else there is no availability, and it says why', async () => {
      const report = await arrange([part('spare', 'HQ', { offline: 30 * DAY })], [{ day: '2026-11-01', away: true, estimated: false, ...sums({ offline: DAY }) }]);
      expect(value(report, 'availability')).toBeNull();
      expect(report.headline[0].detail).toBe('Every device was offline throughout');
      expect(table(report, 'away')).toHaveLength(1);
    });
  });
});
