/**
 * Slow database queries, for the System Status page: how many took longer
 * than SLOW_QUERY_MS in the last hour and day, and the slowest of the day.
 *
 * Fed by Prisma's query event (config/database.js). Only the statement text
 * is kept, never its parameters: Prisma sends values as $1, $2 placeholders,
 * so the text names tables and columns but holds no row data. In memory,
 * single instance, gone on restart.
 */
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_KEPT = 500;
const SLOWEST = 5;
const QUERY_CHARS = 300;

const thresholdFromEnv = () => {
  const n = Number(process.env.SLOW_QUERY_MS);
  return Number.isFinite(n) && n > 0 ? n : 500;
};

class QueryStats {
  constructor({ thresholdMs, now = () => Date.now() } = {}) {
    this.thresholdMs = thresholdMs ?? thresholdFromEnv();
    this.now = now;
    this.startedAt = now();
    this.total = 0;
    this.slowTotal = 0;
    // Slow queries of the last day, oldest first, at most MAX_KEPT.
    this.slow = [];
  }

  /** One finished query. `query` is the statement with placeholders. */
  record(query, durationMs) {
    this.total += 1;
    if (!(durationMs >= this.thresholdMs)) return;
    this.slowTotal += 1;
    const now = this.now();
    this.slow.push({ at: now, durationMs: Math.round(durationMs), query: shorten(query) });
    this.trim(now);
  }

  trim(now) {
    const cutoff = now - DAY_MS;
    while (this.slow.length && (this.slow[0].at < cutoff || this.slow.length > MAX_KEPT)) this.slow.shift();
  }

  stats() {
    const now = this.now();
    this.trim(now);
    const slowest = [...this.slow].sort((a, b) => b.durationMs - a.durationMs).slice(0, SLOWEST)
      .map((q) => ({ at: new Date(q.at).toISOString(), durationMs: q.durationMs, query: q.query }));
    return {
      thresholdMs: this.thresholdMs,
      since: new Date(this.startedAt).toISOString(),
      queries: this.total,
      slowSinceStart: this.slowTotal,
      slowLastHour: this.slow.filter((q) => q.at >= now - HOUR_MS).length,
      slowLastDay: this.slow.length,
      slowest,
    };
  }
}

/** One line, bounded: enough to tell which table and which kind of read. */
function shorten(query) {
  const text = String(query || '').replace(/\s+/g, ' ').trim();
  return text.length > QUERY_CHARS ? `${text.slice(0, QUERY_CHARS)}…` : text;
}

const queryStats = new QueryStats();
module.exports = queryStats;
module.exports.QueryStats = QueryStats;
module.exports.shorten = shorten;
