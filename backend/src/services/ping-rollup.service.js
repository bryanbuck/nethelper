/**
 * Hourly ping rollups per device: the one bounded history NetHelper keeps
 * (MULTI_VENDOR_ROADMAP.md §8l). Everything else that changes over time goes
 * to a monitoring tool through /metrics.
 *
 * The ping monitor reports every device it checked (record()). Results are
 * tallied in memory per device and hour and written every FLUSH_MS, and at
 * shutdown, by adding to that hour's row (INSERT ... ON CONFLICT DO UPDATE),
 * so a crash loses at most one flush interval and a restart nothing. One row
 * per device per hour (DevicePingHour), never per port; rows older than
 * PING_HISTORY_RETENTION_DAYS are deleted by the daily housekeeping (prune()).
 *
 * In memory, single instance, like the ping monitor itself.
 */
const { getPrisma } = require('../config/database');
const logger = require('../utils/logger');

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const FLUSH_MS = 10 * 60 * 1000;
// Rows per INSERT, and per DELETE in prune().
const WRITE_CHUNK = 2000;
const PRUNE_BATCH = 10000;
const PRUNE_MAX_BATCHES = 500;
// A tally the database kept refusing is dropped once its hour is this old,
// so a long outage can't grow memory without bound.
const KEEP_UNWRITTEN_MS = 6 * HOUR_MS;
const DEFAULT_RETENTION_DAYS = 90;
const MAX_MONTHS = 13;

class PingRollupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PingRollupError';
    this.statusCode = 400;
  }
}

const retentionDays = () => {
  const n = Number(process.env.PING_HISTORY_RETENTION_DAYS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RETENTION_DAYS;
};

const hourOf = (at) => Math.floor(new Date(at).getTime() / HOUR_MS) * HOUR_MS;

const emptyTally = (deviceId, hour) => ({
  deviceId, hour, checks: 0, answered: 0, offline: 0, rttMin: null, rttMax: null, rttSum: 0, rttCount: 0,
});

/** Add tally `b` into `a` (same device and hour). Pure apart from `a`. */
function addInto(a, b) {
  a.checks += b.checks;
  a.answered += b.answered;
  a.offline += b.offline;
  a.rttSum += b.rttSum;
  a.rttCount += b.rttCount;
  if (b.rttMin != null) a.rttMin = a.rttMin == null ? b.rttMin : Math.min(a.rttMin, b.rttMin);
  if (b.rttMax != null) a.rttMax = a.rttMax == null ? b.rttMax : Math.max(a.rttMax, b.rttMax);
  return a;
}

/**
 * One hour as the API returns it. lossPct is the share of checks without a
 * reply; avgMs averages the replies that carried a time. Pure.
 */
function pointOf(row) {
  const hour = new Date(row.hour);
  return {
    at: hour.toISOString(),
    checks: row.checks,
    answered: row.answered,
    offline: row.offline,
    lossPct: row.checks ? Math.round(((row.checks - row.answered) / row.checks) * 1000) / 10 : null,
    minMs: row.rttMin ?? null,
    avgMs: row.rttCount ? Math.round(Number(row.rttSum) / row.rttCount) : null,
    maxMs: row.rttMax ?? null,
  };
}

/**
 * Availability from tallies: replies against checks that left the device
 * offline. Checks in between (warning: one or two misses) count for neither
 * side, as in the History tab's availability from ping states. Pure.
 */
const uptimeOf = (answered, offline) => (answered + offline
  ? Math.round((answered / (answered + offline)) * 1000) / 10
  : null);

/** A month key ('2026-12') for a moment in a time zone. */
function monthKey(at, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(new Date(at));
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}`;
}

/** An IANA time zone name Node knows, else a PingRollupError. */
function checkTimeZone(tz) {
  if (tz == null || tz === '') return 'UTC';
  if (typeof tz !== 'string' || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(tz)) throw new PingRollupError('tz must be a time zone name, such as Europe/Paris');
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz }); // eslint-disable-line no-new
  } catch {
    throw new PingRollupError(`Unknown time zone: ${tz}`);
  }
  return tz;
}

class PingRollupService {
  constructor() {
    this.tallies = new Map(); // `${deviceId}|${hour}` -> tally
    this.timer = null;
    this.flushing = null;
    this.lastFlush = null;
  }

  /**
   * One check of one device by the ping monitor.
   * @param {string} deviceId
   * @param {{ alive: boolean, time?: number|null, offline?: boolean }} result -
   *   offline: the check left the device offline
   */
  record(deviceId, { alive, time = null, offline = false }, at = new Date()) {
    const hour = hourOf(at);
    const key = `${deviceId}|${hour}`;
    let tally = this.tallies.get(key);
    if (!tally) {
      tally = emptyTally(deviceId, hour);
      this.tallies.set(key, tally);
    }
    tally.checks += 1;
    if (alive) {
      tally.answered += 1;
      if (Number.isFinite(time) && time >= 0) {
        const ms = Math.round(time);
        tally.rttSum += ms;
        tally.rttCount += 1;
        tally.rttMin = tally.rttMin == null ? ms : Math.min(tally.rttMin, ms);
        tally.rttMax = tally.rttMax == null ? ms : Math.max(tally.rttMax, ms);
      }
    } else if (offline) {
      tally.offline += 1;
    }
  }

  /** Unwritten tallies of one device (the History tab's newest hour). */
  pendingFor(deviceId) {
    return [...this.tallies.values()].filter((t) => t.deviceId === deviceId);
  }

  /** Devices merged into `targetId`: their unwritten tallies go with them. */
  moveDevices(ids, targetId) {
    const from = new Set(ids);
    for (const [key, tally] of [...this.tallies]) {
      if (!from.has(tally.deviceId)) continue;
      this.tallies.delete(key);
      const targetKey = `${targetId}|${tally.hour}`;
      const current = this.tallies.get(targetKey);
      if (current) addInto(current, tally);
      else this.tallies.set(targetKey, { ...tally, deviceId: targetId });
    }
  }

  /** Put tallies back (a failed write), adding to any newer ones for the same hour. */
  restore(tallies, now = Date.now()) {
    let dropped = 0;
    for (const t of tallies) {
      if (now - t.hour > KEEP_UNWRITTEN_MS) {
        dropped += 1;
        continue;
      }
      const key = `${t.deviceId}|${t.hour}`;
      const current = this.tallies.get(key);
      if (current) addInto(current, t);
      else this.tallies.set(key, { ...t });
    }
    if (dropped) logger.warn(`Ping history: dropped ${dropped} hourly tally(ies) the database would not take for ${KEEP_UNWRITTEN_MS / HOUR_MS} hours`);
  }

  /**
   * Write every tally, adding to rows already there. Rows of devices deleted
   * since the check are skipped. A failed write keeps the tallies for the
   * next flush. Never throws; concurrent calls share one write.
   */
  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      const taken = [...this.tallies.values()];
      this.tallies = new Map();
      if (!taken.length) return { written: 0 };
      let written = 0;
      for (let i = 0; i < taken.length; i += WRITE_CHUNK) {
        const chunk = taken.slice(i, i + WRITE_CHUNK);
        try {
          written += await this.write(chunk);
        } catch (error) {
          logger.warn(`Ping history: could not write ${chunk.length} hourly tally(ies): ${error.message}`);
          this.restore(chunk);
        }
      }
      this.lastFlush = { at: new Date().toISOString(), tallies: taken.length, written };
      logger.debug(`Ping history: wrote ${written} hourly row(s)`);
      return { written };
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  async write(tallies) {
    const prisma = getPrisma();
    const col = (fn) => tallies.map(fn);
    // Hours go as ISO text cast to timestamp: the column holds UTC without a
    // zone, and a timestamptz parameter would shift by the session's zone.
    return prisma.$executeRaw`
      INSERT INTO "DevicePingHour" ("deviceId", "hour", "checks", "answered", "offline", "rttMin", "rttMax", "rttSum", "rttCount")
      SELECT u.* FROM unnest(
        ${col((t) => t.deviceId)}::text[],
        ${col((t) => new Date(t.hour).toISOString())}::text[]::timestamp(3)[],
        ${col((t) => t.checks)}::int[],
        ${col((t) => t.answered)}::int[],
        ${col((t) => t.offline)}::int[],
        ${col((t) => t.rttMin)}::int[],
        ${col((t) => t.rttMax)}::int[],
        ${col((t) => t.rttSum)}::int[],
        ${col((t) => t.rttCount)}::int[]
      ) AS u("deviceId", "hour", "checks", "answered", "offline", "rttMin", "rttMax", "rttSum", "rttCount")
      WHERE EXISTS (SELECT 1 FROM "Device" d WHERE d.id = u."deviceId")
      ON CONFLICT ("deviceId", "hour") DO UPDATE SET
        "checks" = "DevicePingHour"."checks" + EXCLUDED."checks",
        "answered" = "DevicePingHour"."answered" + EXCLUDED."answered",
        "offline" = "DevicePingHour"."offline" + EXCLUDED."offline",
        "rttMin" = LEAST("DevicePingHour"."rttMin", EXCLUDED."rttMin"),
        "rttMax" = GREATEST("DevicePingHour"."rttMax", EXCLUDED."rttMax"),
        "rttSum" = "DevicePingHour"."rttSum" + EXCLUDED."rttSum",
        "rttCount" = "DevicePingHour"."rttCount" + EXCLUDED."rttCount"`;
  }

  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }

  /** Stop the timer and write what is left (shutdown). */
  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    // A write already running took its tallies before the newest checks.
    if (this.flushing) await this.flushing;
    await this.flush();
  }

  /**
   * Hourly points of one device in [from, to], oldest first, the unwritten
   * hour(s) included.
   */
  async hours(deviceId, from, to) {
    const prisma = getPrisma();
    const rows = await prisma.devicePingHour.findMany({
      where: { deviceId, hour: { gte: new Date(hourOf(from)), lte: to } },
      orderBy: { hour: 'asc' },
    });
    const byHour = new Map(rows.map((r) => [new Date(r.hour).getTime(), { ...r, hour: new Date(r.hour).getTime() }]));
    for (const t of this.pendingFor(deviceId)) {
      if (t.hour < hourOf(from) || t.hour > new Date(to).getTime()) continue;
      const row = byHour.get(t.hour);
      if (row) addInto(row, t);
      else byHour.set(t.hour, { ...t });
    }
    return [...byHour.values()].sort((a, b) => a.hour - b.hour).map(pointOf);
  }

  /**
   * One device's availability per calendar month in `tz` (newest first, at
   * most `months`), from the stored hours plus the unwritten ones. Hours are
   * UTC-aligned, so in a zone with a half-hour offset a month's edge is off by
   * that half hour.
   */
  async months(deviceId, { tz, months = 3 } = {}) {
    const timeZone = checkTimeZone(tz);
    const count = Math.min(Math.max(Number.parseInt(months, 10) || 3, 1), MAX_MONTHS);
    const prisma = getPrisma();
    let rows;
    try {
      rows = await prisma.$queryRaw`
        SELECT to_char(date_trunc('month', ("hour" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}), 'YYYY-MM') AS "month",
               sum("checks")::int AS "checks", sum("answered")::int AS "answered", sum("offline")::int AS "offline",
               sum("rttSum")::bigint AS "rttSum", sum("rttCount")::int AS "rttCount",
               min("rttMin") AS "rttMin", max("rttMax") AS "rttMax",
               count(*)::int AS "hours", min("hour") AS "first", max("hour") AS "last"
        FROM "DevicePingHour"
        WHERE "deviceId" = ${deviceId}
        GROUP BY 1`;
    } catch (error) {
      // Postgres may not know a zone Node does.
      if (/time zone/i.test(error.message)) throw new PingRollupError(`Unknown time zone: ${timeZone}`);
      throw error;
    }
    const byMonth = new Map(rows.map((r) => [r.month, {
      ...r, rttSum: Number(r.rttSum), first: new Date(r.first).getTime(), last: new Date(r.last).getTime(),
    }]));
    for (const t of this.pendingFor(deviceId)) {
      const key = monthKey(t.hour, timeZone);
      const m = byMonth.get(key);
      if (!m) {
        byMonth.set(key, { ...t, month: key, hours: 1, first: t.hour, last: t.hour });
        continue;
      }
      if (t.hour < m.first || t.hour > m.last) m.hours += 1;
      m.first = Math.min(m.first, t.hour);
      m.last = Math.max(m.last, t.hour);
      addInto(m, t);
    }
    return {
      timeZone,
      retentionDays: retentionDays(),
      months: [...byMonth.values()]
        .sort((a, b) => b.month.localeCompare(a.month))
        .slice(0, count)
        .map((m) => {
          const p = pointOf({ ...m, hour: m.first });
          return {
            month: m.month,
            uptimePct: uptimeOf(m.answered, m.offline),
            checks: m.checks,
            answered: m.answered,
            offline: m.offline,
            lossPct: p.lossPct,
            avgMs: p.avgMs,
            minMs: p.minMs,
            maxMs: p.maxMs,
            hours: m.hours,
            from: new Date(m.first).toISOString(),
            to: new Date(m.last + HOUR_MS).toISOString(),
          };
        }),
    };
  }

  /** Delete rows past PING_HISTORY_RETENTION_DAYS, in batches (housekeeping). */
  async prune(now = new Date()) {
    const prisma = getPrisma();
    const cutoff = new Date(now.getTime() - retentionDays() * DAY_MS).toISOString();
    let total = 0;
    for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
      const count = await prisma.$executeRaw`
        DELETE FROM "DevicePingHour" WHERE ctid IN (
          SELECT ctid FROM "DevicePingHour" WHERE "hour" < ${cutoff}::timestamp(3) LIMIT ${PRUNE_BATCH}
        )`;
      total += count;
      if (count < PRUNE_BATCH) break;
    }
    return { pingHours: total };
  }

  stats() {
    return { pending: this.tallies.size, lastFlush: this.lastFlush, retentionDays: retentionDays() };
  }
}

const service = new PingRollupService();
module.exports = service;
module.exports.PingRollupService = PingRollupService;
module.exports.PingRollupError = PingRollupError;
module.exports.pointOf = pointOf;
module.exports.uptimeOf = uptimeOf;
module.exports.addInto = addInto;
module.exports.monthKey = monthKey;
module.exports.checkTimeZone = checkTimeZone;
module.exports.hourOf = hourOf;
module.exports.FLUSH_MS = FLUSH_MS;
module.exports.KEEP_UNWRITTEN_MS = KEEP_UNWRITTEN_MS;
module.exports.MAX_MONTHS = MAX_MONTHS;
