/** The dashboard's status trend: its query, sharing with the report cache, and errors. */
const mockQueryRaw = jest.fn();
const mockFlush = jest.fn().mockResolvedValue();
jest.mock('../../src/config/database', () => ({ getPrisma: () => ({ $queryRaw: mockQueryRaw }) }));
jest.mock('../../src/services/reports/status-recorder.service', () => ({ flush: mockFlush, recordingEnabled: () => true }));
jest.mock('../../src/services/reports/report-config.service', () => ({ timeZone: async () => 'UTC' }));

const reports = require('../../src/services/reports');

beforeEach(() => {
  jest.clearAllMocks();
  reports.clearCache();
});

it('writes the minutes in memory first, then sums each day of the period', async () => {
  const rows = [{ day: '2026-12-21', estimated: false, devices: 2, online: 100, warning: 0, offline: 72700, maintenance: 0 }];
  mockQueryRaw.mockImplementation(async () => {
    expect(mockFlush).toHaveBeenCalled();
    return rows;
  });
  const result = await reports.statusByDay({ period: '7d' });
  expect(result).toMatchObject({ timeZone: 'UTC', recording: true, days: rows });
  expect(mockQueryRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining([result.from, result.to]));
});

it('is built once for everyone asking the same, apart from other periods', async () => {
  mockQueryRaw.mockResolvedValue([]);
  await Promise.all([reports.statusByDay({ period: '7d' }), reports.statusByDay({ period: '7d' })]);
  expect(mockQueryRaw).toHaveBeenCalledTimes(1);
  await reports.statusByDay({ period: '30d' });
  expect(mockQueryRaw).toHaveBeenCalledTimes(2);
});

it('refuses what a report refuses', async () => {
  await expect(reports.statusByDay({ period: 'year' })).rejects.toThrow(reports.ReportError);
  await expect(reports.statusByDay({ vendor: 'acme' })).rejects.toThrow('vendor must be one of');
});
