/**
 * Hourly rollups of NetHelper's own work, for System Status trends past the
 * hour the in-memory ledgers keep (MULTI_VENDOR_ROADMAP.md §8l):
 *
 *  - kind `cloud`, per integration: calls, ok, rate-limited, errors and call
 *    time, from the cloud API ledger (cloud-providers/api-stats.js);
 *  - kind `job`, per recurring job: runs, failures, skipped runs, overruns
 *    and run time, from run-stats.js.
 *
 * Both ledgers tell this service through their listeners (start()). Tallies
 * are written like the ping history's (utils/hourly-tallies.js): every ten
 * minutes and at shutdown, by adding to the hour's row of `SystemHour`. Rows
 * older than SYSTEM_HISTORY_RETENTION_DAYS are deleted by the daily
 * housekeeping (prune()). In memory, single instance.
 */
const { getPrisma } = require('../config/database');
const {
  HourlyTallies, hourOf, minOf, maxOf, HOUR_MS, DAY_MS,
} = require('../utils/hourly-tallies');
const apiStats = require('./cloud-providers/api-stats');
const runStats = require('./run-stats');

const KINDS = ['cloud', 'job'];
const RANGES = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS, '90d': 90 * DAY_MS };
const DEFAULT_RETENTION_DAYS = 90;
const PRUNE_BATCH = 10000;
const PRUNE_MAX_BATCHES = 500;
// The env-var Central fallback has no integration id.
const ENV_KEY = 'env';

class SystemRollupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SystemRollupError';
    this.statusCode = 400;
  }
}

const retentionDays = () => {
  const n = Number(process.env.SYSTEM_HISTORY_RETENTION_DAYS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RETENTION_DAYS;
};

const emptyTally = (kind, key, hour) => ({
  kind, key, hour, label: null, count: 0, ok: 0, failed: 0, limited: 0, overruns: 0,
  msMin: null, msMax: null, msSum: 0, msCount: 0, intervalMs: null,
});

/** Add tally `b` into `a` (same kind, key and hour). Pure apart from `a`. */
function addInto(a, b) {
  for (const k of ['count', 'ok', 'failed', 'limited', 'overruns', 'msSum', 'msCount']) a[k] += Number(b[k]) || 0;
  a.msMin = minOf(a.msMin, b.msMin);
  a.msMax = maxOf(a.msMax, b.msMax);
  if (b.label) a.label = b.label;
  if (b.intervalMs) a.intervalMs = b.intervalMs;
  return a;
}

function addTime(tally, durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const ms = Math.round(durationMs);
  tally.msSum += ms;
  tally.msCount += 1;
  tally.msMin = minOf(tally.msMin, ms);
  tally.msMax = maxOf(tally.msMax, ms);
}

/** One hour as the API returns it. Pure. */
function pointOf(row) {
  const msCount = Number(row.msCount) || 0;
  return {
    at: new Date(row.hour).toISOString(),
    count: row.count,
    ok: row.ok,
    failed: row.failed,
    limited: row.limited,
    overruns: row.overruns,
    minMs: row.msMin ?? null,
    avgMs: msCount ? Math.round(Number(row.msSum) / msCount) : null,
    maxMs: row.msMax ?? null,
  };
}

/** The window asked for: `range` (24h|7d|30d|90d), default 24h, ending now. */
function windowOf(range, now = Date.now()) {
  const name = range == null || range === '' ? '24h' : range;
  const span = RANGES[name];
  if (!span) throw new SystemRollupError(`range must be one of ${Object.keys(RANGES).join(', ')}`);
  return { range: name, from: new Date(now - span), to: new Date(now) };
}

class SystemRollupService extends HourlyTallies {
  constructor() {
    super({ name: 'System history' });
    this.unsubscribe = [];
  }

  // eslint-disable-next-line class-methods-use-this
  keyOf(t) { return `${t.kind}|${t.key}|${t.hour}`; }

  // eslint-disable-next-line class-methods-use-this
  addInto(a, b) { return addInto(a, b); }

  take(kind, key, at) {
    const hour = hourOf(at);
    return this.tally(`${kind}|${key}|${hour}`, () => emptyTally(kind, key, hour));
  }

  /** One cloud API call (api-stats.js listener). */
  recordCloud({ integrationId, name, outcome, durationMs, at = Date.now() }) {
    const t = this.take('cloud', integrationId ?? ENV_KEY, at);
    if (name) t.label = name;
    t.count += 1;
    if (outcome === 'ok') t.ok += 1;
    else if (outcome === 'rate-limited') t.limited += 1;
    else t.failed += 1;
    addTime(t, durationMs);
  }

  /** One finished or skipped run of a recurring job (run-stats.js listener). */
  recordRun({ name, label, intervalMs, at = Date.now(), record = null, skipped = false }) {
    if (!name) return;
    const t = this.take('job', name, at);
    if (label) t.label = label;
    if (intervalMs) t.intervalMs = intervalMs;
    if (skipped) {
      t.limited += 1;
      return;
    }
    if (!record) return;
    t.count += 1;
    if (record.ok === false) t.failed += 1;
    else t.ok += 1;
    if (record.overrun && !record.manual) t.overruns += 1;
    addTime(t, record.durationMs);
  }

  start() {
    this.unsubscribe.forEach((off) => off());
    this.unsubscribe = [
      apiStats.onRecord((call) => this.recordCloud(call)),
      runStats.onRun((run) => this.recordRun(run)),
    ];
    super.start();
  }

  async stop() {
    this.unsubscribe.forEach((off) => off());
    this.unsubscribe = [];
    await super.stop();
  }

  async write(tallies) {
    const prisma = getPrisma();
    const col = (fn) => tallies.map(fn);
    // Hours go as ISO text cast to timestamp (UTC without a zone), as in ping-rollup.service.js.
    return prisma.$executeRaw`
      INSERT INTO "SystemHour" ("kind", "key", "hour", "label", "count", "ok", "failed", "limited", "overruns", "msMin", "msMax", "msSum", "msCount", "intervalMs")
      SELECT u.* FROM unnest(
        ${col((t) => t.kind)}::text[],
        ${col((t) => t.key)}::text[],
        ${col((t) => new Date(t.hour).toISOString())}::text[]::timestamp(3)[],
        ${col((t) => t.label)}::text[],
        ${col((t) => t.count)}::int[],
        ${col((t) => t.ok)}::int[],
        ${col((t) => t.failed)}::int[],
        ${col((t) => t.limited)}::int[],
        ${col((t) => t.overruns)}::int[],
        ${col((t) => t.msMin)}::int[],
        ${col((t) => t.msMax)}::int[],
        ${col((t) => String(t.msSum))}::text[]::bigint[],
        ${col((t) => t.msCount)}::int[],
        ${col((t) => t.intervalMs)}::int[]
      ) AS u("kind", "key", "hour", "label", "count", "ok", "failed", "limited", "overruns", "msMin", "msMax", "msSum", "msCount", "intervalMs")
      ON CONFLICT ("kind", "key", "hour") DO UPDATE SET
        "label" = COALESCE(EXCLUDED."label", "SystemHour"."label"),
        "count" = "SystemHour"."count" + EXCLUDED."count",
        "ok" = "SystemHour"."ok" + EXCLUDED."ok",
        "failed" = "SystemHour"."failed" + EXCLUDED."failed",
        "limited" = "SystemHour"."limited" + EXCLUDED."limited",
        "overruns" = "SystemHour"."overruns" + EXCLUDED."overruns",
        "msMin" = LEAST("SystemHour"."msMin", EXCLUDED."msMin"),
        "msMax" = GREATEST("SystemHour"."msMax", EXCLUDED."msMax"),
        "msSum" = "SystemHour"."msSum" + EXCLUDED."msSum",
        "msCount" = "SystemHour"."msCount" + EXCLUDED."msCount",
        "intervalMs" = COALESCE(EXCLUDED."intervalMs", "SystemHour"."intervalMs")`;
  }

  /**
   * One integration's or job's hourly points in the window, oldest first,
   * the unwritten hour(s) included. Hours with nothing are left out.
   * @param {{ kind: string, key: string, range?: string }} query
   */
  async history({ kind, key, range } = {}, now = Date.now()) {
    if (!KINDS.includes(kind)) throw new SystemRollupError(`kind must be one of ${KINDS.join(', ')}`);
    if (typeof key !== 'string' || !key || key.length > 200) throw new SystemRollupError('key is required: an integration id or a job name');
    const window = windowOf(range, now);
    const prisma = getPrisma();
    const rows = await prisma.systemHour.findMany({
      where: { kind, key, hour: { gte: new Date(hourOf(window.from)), lte: window.to } },
      orderBy: { hour: 'asc' },
    });
    const byHour = new Map(rows.map((r) => [new Date(r.hour).getTime(), {
      ...r, hour: new Date(r.hour).getTime(), msSum: Number(r.msSum),
    }]));
    for (const t of this.pending((p) => p.kind === kind && p.key === key)) {
      if (t.hour < hourOf(window.from) || t.hour > window.to.getTime()) continue;
      const row = byHour.get(t.hour);
      if (row) addInto(row, t);
      else byHour.set(t.hour, { ...t });
    }
    const sorted = [...byHour.values()].sort((a, b) => a.hour - b.hour);
    const newest = [...sorted].reverse();
    return {
      kind,
      key,
      range: window.range,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      label: newest.find((r) => r.label)?.label ?? null,
      intervalMs: newest.find((r) => r.intervalMs)?.intervalMs ?? null,
      retentionDays: retentionDays(),
      points: sorted.map(pointOf),
    };
  }

  /** Delete rows past SYSTEM_HISTORY_RETENTION_DAYS, in batches (housekeeping). */
  async prune(now = new Date()) {
    const prisma = getPrisma();
    const cutoff = new Date(now.getTime() - retentionDays() * DAY_MS).toISOString();
    let total = 0;
    for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
      const count = await prisma.$executeRaw`
        DELETE FROM "SystemHour" WHERE ctid IN (
          SELECT ctid FROM "SystemHour" WHERE "hour" < ${cutoff}::timestamp(3) LIMIT ${PRUNE_BATCH}
        )`;
      total += count;
      if (count < PRUNE_BATCH) break;
    }
    return { systemHours: total };
  }

  stats() {
    return { pending: this.tallies.size, lastFlush: this.lastFlush, retentionDays: retentionDays() };
  }
}

const service = new SystemRollupService();
module.exports = service;
module.exports.SystemRollupService = SystemRollupService;
module.exports.SystemRollupError = SystemRollupError;
module.exports.pointOf = pointOf;
module.exports.addInto = addInto;
module.exports.windowOf = windowOf;
module.exports.KINDS = KINDS;
module.exports.RANGES = RANGES;
module.exports.ENV_KEY = ENV_KEY;
module.exports.HOUR_MS = HOUR_MS;
