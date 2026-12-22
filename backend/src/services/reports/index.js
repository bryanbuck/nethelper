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

const REPORTS = [require('./summary.report'), require('./availability.report'), require('./inventory.report'), require('./config-protection.report')];
const CACHE_MS = 60 * 1000;
const CACHE_MAX = 50;

const cache = new Map(); // key -> { at, promise }

const describe = ({ id, title, description }) => ({ id, title, description });

async function list() {
  return { reports: REPORTS.map(describe), ...(await reportConfig.get()) };
}

async function run(id, query = {}) {
  const report = REPORTS.find((r) => r.id === id);
  if (!report) throw new ReportError('No such report', 404);
  const now = Date.now();
  const timeZone = await reportConfig.timeZone();
  const filters = readFilters(query);
  const period = resolvePeriod(typeof query.period === 'string' ? query.period : undefined, timeZone, now);
  const key = JSON.stringify([id, period.key, period.from, period.to, timeZone, filters]);

  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.promise;
  const { startMs, endMs, ...shownPeriod } = period;
  const promise = report.build({ period, filters }).then((result) => ({
    ...describe(report),
    generatedAt: new Date(now).toISOString(),
    period: { ...shownPeriod, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() },
    filters,
    ...result,
  }));
  cache.delete(key);
  cache.set(key, { at: now, promise });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}

module.exports = { list, run, ReportError, clearCache: () => cache.clear() };
