/** Finished months of the network summary: when one is saved, how it is served, what is compared. */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));
let mockRows;
let mockDevices;
const clone = (v) => JSON.parse(JSON.stringify(v));
const mockPrisma = {
  monthlySummary: {
    findUnique: jest.fn(async ({ where }) => clone(mockRows.find((r) => r.month === where.month) || null)),
    findMany: jest.fn(async ({ where } = {}) => clone(mockRows.filter((r) => !where || r.month <= where.month.lte).sort((a, b) => b.month.localeCompare(a.month)))),
    createMany: jest.fn(async ({ data }) => { mockRows.push(...clone(data)); return { count: data.length }; }),
    deleteMany: jest.fn(async ({ where }) => { const n = mockRows.length; mockRows = mockRows.filter((r) => r.month >= where.month.lt); return { count: n - mockRows.length }; }),
  },
  device: { findMany: jest.fn(async ({ where }) => mockDevices.filter((id) => where.id.in.includes(id)).map((id) => ({ id }))) },
  reportConfig: { findFirst: jest.fn(async () => ({ id: 'c', timeZone: 'America/New_York' })) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const monthly = require('../../src/services/reports/monthly-summary');
const summary = require('../../src/services/reports/summary.report');
const reports = require('../../src/services/reports');

const built = (over = {}) => ({
  notes: ['a note'],
  headline: [{ key: 'availability', value: 99.5, kind: 'percent' }, { key: 'devices', value: 10, kind: 'number' }],
  series: [],
  tables: [
    { key: 'devices', columns: [{ key: 'device', kind: 'device' }], rows: [{ device: { id: 'here', name: 'sw1' } }, { device: { id: 'gone', name: 'sw2' } }] },
    { key: 'changes', columns: [{ key: 'count', kind: 'number' }], rows: [{ key: 'configChanges', label: 'x', count: 7 }] },
  ],
  ...over,
});
const at = (iso) => new Date(iso);

beforeEach(() => {
  jest.useFakeTimers({ now: at('2026-12-02T09:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
  mockRows = [];
  mockDevices = ['here'];
  jest.spyOn(summary, 'build').mockImplementation(async () => built());
  reports.clearCache();
});
afterEach(() => jest.useRealTimers());

describe('saving', () => {
  it('saves the month that ended once, and never replaces it', async () => {
    expect(await reports.saveMonth(at('2026-12-02T09:00:00Z'))).toEqual({ saved: 1, dropped: 0 });
    expect(await reports.saveMonth(at('2026-12-03T09:00:00Z'))).toEqual({ saved: 0, dropped: 0 });
    expect(summary.build).toHaveBeenCalledTimes(1);
    expect(mockRows).toHaveLength(1);
    expect(mockRows[0]).toMatchObject({ month: '2026-11', result: { id: 'summary', period: { from: '2026-11-01', to: '2026-11-30', timeZone: 'America/New_York' } } });
  });
  it.each([
    ['the month has not ended in the report time zone', '2026-12-01T04:00:00Z', []],
    ['its last minutes may still be in the recorder', '2026-12-01T05:02:00Z', []],
    ['it has just settled', '2026-12-01T05:06:00Z', ['2026-11']],
    ['device counts would no longer describe it', '2026-12-09T05:00:00Z', []],
  ])('%s', async (_name, now, expected) => {
    jest.setSystemTime(at(now));
    await reports.saveMonth(at(now));
    expect(mockRows.map((r) => r.month).filter((m) => m === '2026-11')).toEqual(expected);
  });
  it('keeps 13 months, over a year end', async () => {
    mockRows = ['2025-10', '2025-11', '2026-10'].map((month) => ({ month, result: built() }));
    expect(await reports.saveMonth(at('2026-12-02T09:00:00Z'))).toEqual({ saved: 1, dropped: 1 });
    expect(mockRows.map((r) => r.month)).toEqual(['2025-11', '2026-10', '2026-11']);
    expect(monthly.monthsBefore('2026-01', 1)).toBe('2025-12');
  });
  it('a failed build saves nothing, so the next day tries again', async () => {
    summary.build.mockRejectedValueOnce(new Error('down'));
    await expect(reports.saveMonth(at('2026-12-02T09:00:00Z'))).rejects.toThrow('down');
    expect(await reports.saveMonth(at('2026-12-03T09:00:00Z'))).toMatchObject({ saved: 1 });
  });
});

describe('reading', () => {
  beforeEach(async () => { await reports.saveMonth(); summary.build.mockClear(); });

  it('serves the saved month, however it is asked for; a device deleted since loses its link', async () => {
    for (const period of ['2026-11', 'last-month']) {
      const result = await reports.run('summary', { period }); // eslint-disable-line no-await-in-loop
      expect(result).toMatchObject({ saved: true, period: { key: period, label: 'November 2026' } });
      expect(result.notes[0]).toMatch(/saved after it ended/);
      expect(result.tables[0].rows.map((r) => r.device)).toEqual([{ id: 'here', name: 'sw1' }, { id: null, name: 'sw2' }]);
    }
    expect(summary.build).not.toHaveBeenCalled();
  });
  it('a filter, a month not saved or a running period is worked out', async () => {
    for (const query of [{ period: '2026-11', vendor: 'cisco' }, { period: '2026-10' }, { period: 'this-month' }, {}]) {
      expect((await reports.run('summary', query)).saved).toBeUndefined(); // eslint-disable-line no-await-in-loop
    }
    expect(summary.build).toHaveBeenCalledTimes(4);
  });
  it('lists saved months and compares them, up to the month shown, for the whole network only', async () => {
    mockRows.push({ month: '2026-10', result: built({ headline: [], tables: [] }) });
    const table = async (query) => (await reports.run('summary', query)).tables.find((t) => t.key === 'months');
    expect((await reports.list()).savedMonths).toEqual(['2026-11', '2026-10']);
    const { rows } = await table({});
    expect(rows[0]).toMatchObject({ month: 'Nov 2026', availability: 99.5, devices: 10, configChanges: 7 });
    // A figure that month didn't have is unknown, not 0.
    expect(rows[1]).toMatchObject({ month: 'Oct 2026', availability: null, configChanges: null });
    expect((await table({ period: '2026-10' })).rows).toHaveLength(1);
    expect(await table({ vendor: 'cisco' })).toBeUndefined();
    expect(mockRows[0].result.tables.some((t) => t.key === 'months')).toBe(false); // added when read, never stored
  });
});
