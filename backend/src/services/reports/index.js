/**
 * Reports (ROADMAP item 28): rollups of what NetHelper already holds, never a
 * reason to collect more. Each report is a module { id, title, description,
 * build({ period, filters }) } returning the shape in report-common.js.
 * Results are kept in memory for a minute, and one build is shared by
 * everyone asking for the same thing. Nothing here names a client or
 * carries config text, so every role may read it.
 */
const { ReportError, resolvePeriod, readFilters } = require('./report-common');
const reportConfig = require('./report-config.service');
const monthly = require('./monthly-summary');
const statusDays = require('./status-days');

const REPORTS = [
  require('./summary.report'), require('./availability.report'), require('./problems.report'), require('./inventory.report'), require('./config-protection.report'),
];
const CACHE_MS = 60 * 1000;
const CACHE_MAX = 50;

const cache = new Map(); // key -> { at, promise }

const describe = ({ id, title, description }) => ({ id, title, description });

async function list() {
  const [config, savedMonths] = await Promise.all([reportConfig.get(), monthly.months()]);
  return { reports: REPORTS.map(describe), savedMonths, ...config };
}

/** A report built now, in the shape report-common.js describes. */
async function make(report, { period, filters }, now) {
  const { startMs, endMs, ...shownPeriod } = period;
  const result = await report.build({ period, filters });
  return {
    ...describe(report),
    generatedAt: new Date(now).toISOString(),
    period: { ...shownPeriod, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() },
    filters,
    ...result,
  };
}

/** The whole network's summary: a finished month as it was saved, and the saved months side by side. */
async function makeSummary(report, { period, filters }, now) {
  const month = monthly.finishedMonth(period, now);
  const [saved, months] = await Promise.all([month && monthly.read(month), monthly.comparison(period.to)]);
  const result = saved ? { ...saved, period: { ...saved.period, key: period.key } } : await make(report, { period, filters }, now);
  return months ? { ...result, tables: [...result.tables, months] } : result;
}

/** Housekeeping's daily step: keep the month that ended. */
async function saveMonth(now = new Date()) {
  const summary = REPORTS.find((r) => r.id === 'summary');
  return monthly.saveDue((what) => make(summary, what, now.getTime()), await reportConfig.timeZone(), now.getTime());
}

/** Answer `build({ period, filters }, now)` for a query, kept a minute and shared by everyone asking the same. */
async function cached(id, query, build) {
  const now = Date.now();
  const timeZone = await reportConfig.timeZone();
  const filters = readFilters(query);
  const period = resolvePeriod(typeof query.period === 'string' ? query.period : undefined, timeZone, now);
  const key = JSON.stringify([id, period.key, period.from, period.to, timeZone, filters]);

  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.promise;
  const promise = build({ period, filters }, now);
  cache.delete(key);
  cache.set(key, { at: now, promise });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}

async function run(id, query = {}) {
  const report = REPORTS.find((r) => r.id === id);
  if (!report) throw new ReportError('No such report', 404);
  return cached(id, query, (what, now) => {
    const build = id === 'summary' && monthly.wholeNetwork(what.filters) ? makeSummary : make;
    return build(report, what, now);
  });
}

/** Recorded status per day (status-days.js); the same period and filters as a report. */
const statusByDay = (query = {}) => cached('status-days', query, (what) => statusDays.read(what));

module.exports = {
  list, run, statusByDay, saveMonth, ReportError, clearCache: () => cache.clear(),
};
