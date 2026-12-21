/**
 * Hourly history of service checks (CheckHour): per check and hour, how many
 * runs passed (up), were slow or partly wrong (degraded) or failed (down),
 * and their latency. check.service.js apply() reports every run (record());
 * tallies are written like the ping history's (utils/hourly-tallies.js):
 * every ten minutes and at shutdown, by adding to the hour's row.
 *
 * The /checks details chart and availability read history(); /metrics reads
 * the check rows themselves. Rows cascade with their check and are deleted
 * after CHECK_EVENT_RETENTION_DAYS by the daily housekeeping (prune()).
 *
 * In memory, single instance, like the scheduler.
 */
const { getPrisma } = require('../../config/database');
const {
  HourlyTallies, hourOf, minOf, maxOf, HOUR_MS, DAY_MS,
} = require('../../utils/hourly-tallies');

const PRUNE_BATCH = 10000;
const PRUNE_MAX_BATCHES = 500;
const DEFAULT_RETENTION_DAYS = 90;
const RANGES = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS, '90d': 90 * DAY_MS };
const OUTCOMES = ['up', 'degraded', 'down'];

class CheckHistoryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CheckHistoryError';
    this.statusCode = 400;
  }
}

const retentionDays = () => {
  const n = Number(process.env.CHECK_EVENT_RETENTION_DAYS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RETENTION_DAYS;
};

const emptyTally = (checkId, hour) => ({
  checkId, hour, runs: 0, up: 0, degraded: 0, down: 0, latencyMin: null, latencyMax: null, latencySum: 0, latencyCount: 0,
});

/** Add tally `b` into `a` (same check and hour). Pure apart from `a`. */
function addInto(a, b) {
  a.runs += b.runs;
  a.up += b.up;
  a.degraded += b.degraded;
  a.down += b.down;
  a.latencySum += b.latencySum;
  a.latencyCount += b.latencyCount;
  a.latencyMin = minOf(a.latencyMin, b.latencyMin);
  a.latencyMax = maxOf(a.latencyMax, b.latencyMax);
  return a;
}

/** One hour as the API returns it. Pure. */
function pointOf(row) {
  return {
    at: new Date(row.hour).toISOString(),
    runs: row.runs,
    up: row.up,
    degraded: row.degraded,
    down: row.down,
    minMs: row.latencyMin ?? null,
    avgMs: row.latencyCount ? Math.round(Number(row.latencySum) / row.latencyCount) : null,
    maxMs: row.latencyMax ?? null,
  };
}

/** Share of runs that didn't fail (degraded counts as up, as for the device status). Pure. */
const availabilityOf = ({ runs, down }) => (runs ? Math.round(((runs - down) / runs) * 1000) / 10 : null);

/** Totals over points: runs, outcomes, availability, latency. Pure. */
function totalsOf(points) {
  const t = {
    runs: 0, up: 0, degraded: 0, down: 0, minMs: null, maxMs: null, avgMs: null,
  };
  let sum = 0;
  let count = 0;
  for (const p of points) {
    t.runs += p.runs;
    t.up += p.up;
    t.degraded += p.degraded;
    t.down += p.down;
    t.minMs = minOf(t.minMs, p.minMs);
    t.maxMs = maxOf(t.maxMs, p.maxMs);
    // Hour averages weighted by the hour's passing runs: close enough without the raw sums.
    if (p.avgMs != null) {
      const weight = Math.max(p.runs - p.down, 1);
      sum += p.avgMs * weight;
      count += weight;
    }
  }
  t.avgMs = count ? Math.round(sum / count) : null;
  t.availabilityPct = availabilityOf(t);
  return t;
}

function windowOf(range, now = Date.now()) {
  const name = range == null || range === '' ? '24h' : range;
  const span = RANGES[name];
  if (!span) throw new CheckHistoryError(`range must be one of ${Object.keys(RANGES).join(', ')}`);
  return { range: name, from: new Date(now - span), to: new Date(now) };
}

class CheckRollupService extends HourlyTallies {
  constructor() {
    super({ name: 'Check history' });
  }

  // eslint-disable-next-line class-methods-use-this
  keyOf(t) { return `${t.checkId}|${t.hour}`; }

  // eslint-disable-next-line class-methods-use-this
  addInto(a, b) { return addInto(a, b); }

  /**
   * One run of one check.
   * @param {string} checkId
   * @param {{ outcome: 'up'|'degraded'|'down', latencyMs?: number|null }} result
   */
  record(checkId, { outcome, latencyMs = null }, at = new Date()) {
    if (!OUTCOMES.includes(outcome)) return;
    const hour = hourOf(at);
    const t = this.tally(`${checkId}|${hour}`, () => emptyTally(checkId, hour));
    t.runs += 1;
    t[outcome] += 1;
    // A failed run's time is how long it took to fail (often the timeout): not a latency.
    if (outcome !== 'down' && Number.isFinite(latencyMs) && latencyMs >= 0) {
      const ms = Math.round(latencyMs);
      t.latencySum += ms;
      t.latencyCount += 1;
      t.latencyMin = minOf(t.latencyMin, ms);
      t.latencyMax = maxOf(t.latencyMax, ms);
    }
  }

  /** Rows of checks deleted since the run are skipped. */
  async write(tallies) {
    const prisma = getPrisma();
    const col = (fn) => tallies.map(fn);
    return prisma.$executeRaw`
      INSERT INTO "CheckHour" ("checkId", "hour", "runs", "up", "degraded", "down", "latencyMin", "latencyMax", "latencySum", "latencyCount")
      SELECT u.* FROM unnest(
        ${col((t) => t.checkId)}::text[],
        ${col((t) => new Date(t.hour).toISOString())}::text[]::timestamp(3)[],
        ${col((t) => t.runs)}::int[],
        ${col((t) => t.up)}::int[],
        ${col((t) => t.degraded)}::int[],
        ${col((t) => t.down)}::int[],
        ${col((t) => t.latencyMin)}::int[],
        ${col((t) => t.latencyMax)}::int[],
        ${col((t) => t.latencySum)}::int[],
        ${col((t) => t.latencyCount)}::int[]
      ) AS u("checkId", "hour", "runs", "up", "degraded", "down", "latencyMin", "latencyMax", "latencySum", "latencyCount")
      WHERE EXISTS (SELECT 1 FROM "ServiceCheck" c WHERE c.id = u."checkId")
      ON CONFLICT ("checkId", "hour") DO UPDATE SET
        "runs" = "CheckHour"."runs" + EXCLUDED."runs",
        "up" = "CheckHour"."up" + EXCLUDED."up",
        "degraded" = "CheckHour"."degraded" + EXCLUDED."degraded",
        "down" = "CheckHour"."down" + EXCLUDED."down",
        "latencyMin" = LEAST("CheckHour"."latencyMin", EXCLUDED."latencyMin"),
        "latencyMax" = GREATEST("CheckHour"."latencyMax", EXCLUDED."latencyMax"),
        "latencySum" = "CheckHour"."latencySum" + EXCLUDED."latencySum",
        "latencyCount" = "CheckHour"."latencyCount" + EXCLUDED."latencyCount"`;
  }

  /** A deleted check's unwritten tallies (they would be skipped anyway). */
  forget(checkIds) {
    const ids = new Set(checkIds);
    for (const [key, t] of [...this.tallies]) if (ids.has(t.checkId)) this.tallies.delete(key);
  }

  /**
   * Hourly points of some checks in [from, to], oldest first, unwritten hours
   * included: a Map of checkId to points. Hours without runs are left out.
   */
  async pointsFor(checkIds, from, to) {
    const out = new Map(checkIds.map((id) => [id, new Map()]));
    if (!checkIds.length) return new Map();
    const start = hourOf(from);
    const end = new Date(to).getTime();
    const rows = await getPrisma().checkHour.findMany({
      where: { checkId: { in: checkIds }, hour: { gte: new Date(start), lte: new Date(end) } },
      orderBy: { hour: 'asc' },
    });
    for (const r of rows) out.get(r.checkId)?.set(new Date(r.hour).getTime(), { ...r, hour: new Date(r.hour).getTime() });
    const wanted = new Set(checkIds);
    for (const t of this.pending((p) => wanted.has(p.checkId))) {
      if (t.hour < start || t.hour > end) continue;
      const byHour = out.get(t.checkId);
      const row = byHour.get(t.hour);
      if (row) addInto(row, t);
      else byHour.set(t.hour, { ...t });
    }
    return new Map([...out].map(([id, byHour]) => [id, [...byHour.values()].sort((a, b) => a.hour - b.hour).map(pointOf)]));
  }

  /** One check's hourly points over a range ending now, plus totals (the details chart). */
  async history(checkId, { range } = {}, now = Date.now()) {
    const window = windowOf(range, now);
    const points = (await this.pointsFor([checkId], window.from, window.to)).get(checkId) || [];
    return {
      checkId,
      range: window.range,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      retentionDays: retentionDays(),
      hourMs: HOUR_MS,
      totals: totalsOf(points),
      points,
    };
  }

  /** Delete rows past CHECK_EVENT_RETENTION_DAYS, in batches (housekeeping). */
  async prune(now = new Date()) {
    const prisma = getPrisma();
    const cutoff = new Date(now.getTime() - retentionDays() * DAY_MS).toISOString();
    let total = 0;
    for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
      const count = await prisma.$executeRaw`
        DELETE FROM "CheckHour" WHERE ctid IN (
          SELECT ctid FROM "CheckHour" WHERE "hour" < ${cutoff}::timestamp(3) LIMIT ${PRUNE_BATCH}
        )`;
      total += count;
      if (count < PRUNE_BATCH) break;
    }
    return { checkHours: total };
  }

  stats() {
    return { pending: this.tallies.size, lastFlush: this.lastFlush, retentionDays: retentionDays() };
  }
}

const service = new CheckRollupService();
module.exports = service;
module.exports.CheckRollupService = CheckRollupService;
module.exports.CheckHistoryError = CheckHistoryError;
module.exports.addInto = addInto;
module.exports.pointOf = pointOf;
module.exports.totalsOf = totalsOf;
module.exports.availabilityOf = availabilityOf;
module.exports.RANGES = RANGES;
