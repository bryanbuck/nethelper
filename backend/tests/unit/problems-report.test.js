/** Problems report: which alerts are one problem, and what the report leaves out. */
const mockPrisma = {};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/alert.service', () => ({ getRules: jest.fn(async () => []) }));
const alertService = require('../../src/services/alert.service');
const { build, problemsOf, median, kindsText } = require('../../src/services/reports/problems.report');
const { resolvePeriod, readFilters } = require('../../src/services/reports/report-common');

const at = (text) => new Date(`2026-11-${text}:00Z`);
const NOW = Date.parse('2026-12-10T12:00:00Z');
/** alert('device.offline', '10T08:00', '10T09:00', …): no end = still open. */
const alert = (rule, start, end, over) => ({
  rule, severity: 'warning', status: end ? 'resolved' : 'open', dedupKey: `${rule}:sw1`, deviceId: 'sw1', port: null, title: 'SECRET-CLIENT is gone',
  firstSeenAt: at(start), acknowledgedAt: null, resolvedAt: end ? at(end) : null, resolvedBy: end ? 'auto' : null, ...over,
});

test('median: the middle one, between the middle two, none of nothing', () => {
  expect([median([9, 1, 5]), median([1, 2, 4, 100]), median([])]).toEqual([5, 3, null]);
});

describe('one outage is one problem', () => {
  const PING = 'device.offline';
  const CLOUD = 'device.cloud-offline';
  const count = (...alerts) => problemsOf(alerts).length;
  it('seen by ping and by the cloud, overlapping or minutes later', () => {
    const [p] = problemsOf([alert(CLOUD, '10T08:05', '10T09:10'), alert(PING, '10T08:00', '10T09:00', { severity: 'critical' })]);
    expect(p).toMatchObject({ kind: 'Offline', severity: 'critical', start: at('10T08:00').getTime(), seconds: 70 * 60 });
    expect(count(alert(PING, '10T08:00', '10T08:03'), alert(CLOUD, '10T08:10', '10T08:20'))).toBe(1);
  });
  it('but an outage later, or the same source again within minutes, is another', () => {
    expect(count(alert(PING, '10T08:00', '10T08:03'), alert(CLOUD, '10T08:30', '10T08:40'))).toBe(2);
    expect(count(alert(PING, '10T08:00', '10T08:03'), alert(PING, '10T08:10', '10T08:20'))).toBe(2);
  });
  it('ping bouncing during one cloud outage stays one', () => {
    expect(count(alert(CLOUD, '10T08:00', '10T12:00'), alert(PING, '10T08:01', '10T08:30'), alert(PING, '10T09:00', '10T11:00'))).toBe(1);
  });
  it('is open while any part is, and other problems at the time stand alone', () => {
    const problems = problemsOf([alert(PING, '10T08:00', '10T09:00'), alert(CLOUD, '10T08:05'), alert('backup.failed', '10T08:10', '10T10:00')]);
    expect(problems.map((p) => [p.kind, p.seconds])).toEqual([['Config backup failed', 6600], ['Offline', null]]);
  });
});

test('what went wrong: most frequent first, ports named, a long list cut short', () => {
  const p = (kind, port = null) => ({ kind, port });
  expect(kindsText([p('B'), p('A', '1/1/3'), p('A', '1/1/3'), p('C'), p('D')])).toBe('A (port 1/1/3) ×2, B, C and 1 more');
  expect(kindsText(['1', '2', '3', '4'].map((port) => p('A', port)))).toBe('A (4 ports) ×4');
});

describe('the report', () => {
  const arrange = (alerts, { alarms = [], query = {} } = {}) => {
    Object.assign(mockPrisma, {
      device: { findMany: jest.fn(async () => [{ id: 'sw1', name: 'sw1', location: 'HQ', type: 'switch' }, { id: 'sw2', name: 'sw2', location: null, type: 'switch' }]) },
      alert: { findMany: jest.fn(async () => alerts) },
      cloudAlarm: { findMany: jest.fn(async () => alarms) },
    });
    return build({ period: resolvePeriod('2026-11', 'UTC', NOW), filters: readFilters(query) }, NOW);
  };
  const rows = (report, key) => report.tables.find((t) => t.key === key)?.rows;
  const figure = (report, key) => report.headline.find((h) => h.key === key);

  it('counts what began in the period, and lists what is open whenever it began', async () => {
    const old = { firstSeenAt: new Date('2026-10-20T00:00:00Z'), deviceId: 'sw2', status: 'acknowledged', acknowledgedAt: new Date('2026-10-21T00:00:00Z') };
    const report = await arrange([
      alert('device.offline', '01T00:00', null, old),
      ...['05', '06', '07'].map((d) => alert('device.offline', `${d}T08:00`, `${d}T09:00`)),
      alert('device.offline', '08T08:00', '08T09:00', { resolvedBy: 'merge' }),
    ]);
    expect(figure(report, 'problems')).toMatchObject({ value: 3, detail: 'On 1 device, from 3 alerts' });
    expect(figure(report, 'repeating').value).toBe(1);
    expect(figure(report, 'open')).toMatchObject({ value: 1, detail: '0 not acknowledged', tone: null });
    expect(figure(report, 'toResolve').value).toBe(3600);
    expect(rows(report, 'devices')).toEqual([expect.objectContaining({ device: { id: 'sw1', name: 'sw1' }, site: 'HQ', problems: 3, kinds: 'Offline ×3', open: 0 })]);
    expect(rows(report, 'open')).toEqual([expect.objectContaining({ device: { id: 'sw2', name: 'sw2' }, site: 'No site', acknowledged: 'Yes', since: '2026-10-20T00:00:00.000Z' })]);
  });

  it('an outage that began just before the period is not counted again by its cloud alert', async () => {
    const report = await arrange([
      alert('device.offline', '01T00:00', '01T00:30', { firstSeenAt: new Date('2026-10-31T23:58:00Z') }), alert('device.cloud-offline', '01T00:04', '01T00:40'),
    ]);
    expect(figure(report, 'problems').value).toBe(0);
  });

  it('a cloud contradicting itself within a minute is left out, and said', async () => {
    const report = await arrange([alert('device.cloud-offline', '05T08:00', '05T08:00', { resolvedAt: new Date('2026-11-05T08:00:01Z') })]);
    expect(figure(report, 'problems').value).toBe(0);
    expect(rows(report, 'types')).toEqual([]);
    expect(report.notes.join(' ')).toMatch(/1 cloud offline alert that cleared within a minute is left out/);
  });

  it('what belongs to no device, or to one outside the filter, is not mixed in', async () => {
    const alerts = [alert('sync.failed', '05T08:00', '05T09:00', { deviceId: null, title: 'Device sync failed for Cloud A' }), alert('backup.failed', '05T08:00', '05T09:00', { deviceId: 'watched-one' })];
    const alarms = [{ provider: 'juniper_mist', name: 'Switch Offline', severity: 'critical', status: 'active', deviceId: null, raisedAt: at('05T08:00') }];
    const whole = await arrange(alerts, { alarms });
    expect(figure(whole, 'problems').value).toBe(0);
    expect(rows(whole, 'own')).toEqual([expect.objectContaining({ label: 'Cloud sync failed', subject: 'Device sync failed for Cloud A', count: 1, toResolve: 3600 })]);
    expect(rows(whole, 'alarms')).toEqual([expect.objectContaining({ label: 'Switch Offline', cloud: 'Juniper Mist', severity: 'Critical', count: 1, devices: 0, open: 1 })]);
    const filtered = await arrange(alerts, { alarms, query: { site: 'HQ' } });
    expect(rows(filtered, 'own')).toBeUndefined();
    expect(rows(filtered, 'alarms')).toEqual([]);
  });

  it('never shows a device alert\'s title, names rules that are off, and says what is no longer kept', async () => {
    alertService.getRules.mockResolvedValueOnce([{ label: 'PoE fault', enabled: false }, { label: 'Low disk space', enabled: true }]);
    const report = await arrange([alert('port.expected-client', '05T08:00', '05T08:02', { port: '1/1/5' })]);
    expect(JSON.stringify(report)).not.toContain('SECRET-CLIENT');
    expect(report.notes.join(' ')).toMatch(/so it raises nothing: PoE fault\./);
    expect(report.notes.join(' ')).toMatch(/Cloud alarms are kept 30 days/);
    expect(report.notes.join(' ')).not.toMatch(/Resolved alerts are kept/);
  });
});
