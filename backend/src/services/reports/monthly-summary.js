/**
 * Finished months of the network summary, kept as they were made (table
 * MonthlySummary, the last 13). Alerts and config backups are deleted long
 * before a year is over, and device counts are only known as of now, so
 * without this a month could not be compared with a later one.
 *
 * Only the whole network is saved: with a filter, a past month is worked out
 * from what is still stored. Housekeeping saves a month once, on its first
 * daily run after the month ended.
 */
const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const { addDays, dayKeyOf, DAY_MS } = require('../../utils/zoned-days');
const { resolvePeriod, readFilters } = require('./report-common');

const KEEP_MONTHS = 13;
// The recorder's last minute of the month must have been read.
const SETTLE_MS = 5 * 60 * 1000;
// Device counts, firmware and backups are as of the save: later than this they
// would not describe the month (a new install, or months without running).
const SAVE_WITHIN_MS = 7 * DAY_MS;

const monthLabel = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 'YYYY-MM' n months earlier. */
function monthsBefore(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
}

const wholeNetwork = (filters) => !filters.site && !filters.group && !filters.vendor && filters.class === 'network';

/** The finished calendar month a period is, or null. Rolling periods and the current month end now. */
const finishedMonth = (period, now) => (period.endMs < now ? period.from.slice(0, 7) : null);

/** Save last month if it is due, and drop months past the 13. make: ({ period, filters }) => report. */
async function saveDue(make, timeZone, now = Date.now()) {
  const prisma = getPrisma();
  const today = dayKeyOf(now, timeZone);
  const month = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const { count: dropped } = await prisma.monthlySummary.deleteMany({ where: { month: { lt: monthsBefore(month, KEEP_MONTHS - 1) } } });
  const period = resolvePeriod(month, timeZone, now);
  const age = now - period.endMs;
  if (age < SETTLE_MS || age > SAVE_WITHIN_MS) return { saved: 0, dropped };
  if (await prisma.monthlySummary.findUnique({ where: { month }, select: { month: true } })) return { saved: 0, dropped };
  const result = await make({ period, filters: readFilters({}) });
  // skipDuplicates: what is saved stays as it was.
  const { count: saved } = await prisma.monthlySummary.createMany({ data: [{ month, result }], skipDuplicates: true });
  if (saved) logger.info(`Reports: saved the network summary of ${month}`);
  return { saved, dropped };
}

/** Months there is a saved summary of, newest first. */
async function months() {
  return (await getPrisma().monthlySummary.findMany({ select: { month: true }, orderBy: { month: 'desc' } })).map((r) => r.month);
}

/** A saved month as a report result, or null. Devices deleted since are named without a link. */
async function read(month) {
  const row = await getPrisma().monthlySummary.findUnique({ where: { month } });
  if (!row) return null;
  const { result } = row;
  const cells = result.tables.flatMap((t) => t.columns.filter((c) => c.kind === 'device').flatMap((c) => t.rows.map((r) => r[c.key])));
  const ids = [...new Set(cells.map((c) => c.id).filter(Boolean))];
  const existing = new Set((await getPrisma().device.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((d) => d.id));
  for (const cell of cells) if (!existing.has(cell.id)) cell.id = null;
  return {
    ...result,
    saved: true,
    notes: ['This month was saved after it ended and is not worked out again.', ...result.notes],
  };
}

const COLUMNS = [
  { key: 'month', label: 'Month', kind: 'text' },
  { key: 'availability', label: 'Availability', kind: 'percent' },
  { key: 'away', label: 'Offline throughout', kind: 'number' }, // left out of the availability
  { key: 'outages', label: 'Outages', kind: 'number' },
  { key: 'alerts', label: 'Alerts', kind: 'number' },
  { key: 'devices', label: 'Devices', kind: 'number' },
  { key: 'backups', label: 'Backups', kind: 'percent' },
  { key: 'configChanges', label: 'Config changes', kind: 'number' },
  { key: 'mixedFirmware', label: 'Mixed firmware', kind: 'number' },
];

/** The saved months up to a day, side by side; null when there are none. */
async function comparison(to) {
  const rows = await getPrisma().monthlySummary.findMany({ where: { month: { lte: to.slice(0, 7) } }, orderBy: { month: 'desc' } });
  if (!rows.length) return null;
  return {
    key: 'months',
    title: 'Month by month',
    note: `Each month as it was saved after it ended, for the last ${KEEP_MONTHS} months.`,
    columns: COLUMNS,
    rows: rows.map(({ month, result }) => {
      const headline = Object.fromEntries(result.headline.map((h) => [h.key, h.value]));
      const changes = result.tables.find((t) => t.key === 'changes')?.rows.find((r) => r.key === 'configChanges');
      return {
        ...Object.fromEntries(COLUMNS.map((c) => [c.key, headline[c.key] ?? null])),
        month: monthLabel(month),
        configChanges: changes?.count ?? null,
      };
    }),
  };
}

/** Inside a merge: a merged-away device's saved rows link to the kept one. */
async function repointDevices(tx, sourceIds, targetId) {
  for (const id of sourceIds) {
    await tx.$executeRaw`
      UPDATE "MonthlySummary" SET "result" = replace("result"::text, ${id}, ${targetId})::jsonb
      WHERE "result"::text LIKE ${`%${id}%`}`;
  }
}

module.exports = {
  saveDue, months, read, comparison, repointDevices, wholeNetwork, finishedMonth, monthsBefore, KEEP_MONTHS,
};
