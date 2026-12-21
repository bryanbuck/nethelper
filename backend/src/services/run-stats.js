/**
 * How the recurring background work is doing: cloud sync, the cloud status
 * refresh, the alarm poll, topology and port-client collection, scheduled
 * config backups (and, for "has it stopped?", the ping sweep, which keeps its
 * own richer history in ping-sweep-stats.js).
 *
 * One record per run in memory (24 hours, single instance, gone on restart),
 * built on the ping monitor's history. `track()` times a run and is also the
 * overlap guard: a scheduled run that would start while the last one of the
 * same job is still going is skipped and counted, not run beside it.
 * `conditions()` is what services/health-watch.service.js turns into the
 * `job.overrun` and `job.stalled` alerts; `stats()` feeds System Status.
 */
const { SweepHistory, overrunStreak, OVERRUN_STREAK, HOUR_MS } = require('./ping-sweep-stats');
const { CronExpressionParser } = require('cron-parser');
const logger = require('../utils/logger');

// A job with no finished run for this many intervals has stalled (it stopped
// firing, or one run never returned).
const STALLED_INTERVALS = 3;
// ...but never sooner than this: a 1-minute job gets a few minutes' grace.
const STALLED_MIN_MS = 10 * 60 * 1000;

class RunStats {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.startedAt = now();
    this.jobs = new Map();
    this.listeners = [];
  }

  /**
   * Hear every finished or skipped run (the hourly rollups,
   * system-rollup.service.js): `{ name, label, intervalMs, at, record }` or
   * `{ ..., skipped: true }`. A listener's error never reaches the job.
   */
  onRun(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((l) => l !== fn); };
  }

  notify(job, extra) {
    for (const listener of this.listeners) {
      try {
        listener({ name: job.name, label: job.label, intervalMs: job.intervalMs, at: this.now(), ...extra });
      } catch { /* a listener never breaks the job */ }
    }
  }

  job(name) {
    let job = this.jobs.get(name);
    if (!job) {
      job = {
        name,
        label: name,
        intervalMs: null,
        // Raise job.overrun / job.stalled for it (the ping sweep has its own overrun rule).
        overrunAlert: true,
        stallAlert: true,
        expected: false,
        expectedAt: this.now(),
        history: new SweepHistory(),
        running: null,
        skipped: 0,
        abandoned: 0,
        lastSkippedAt: null,
        lastFinishedAt: null,
      };
      this.jobs.set(name, job);
    }
    return job;
  }

  /**
   * Declare a recurring job, so a run that never comes is noticed. Call it
   * where the repeatable job is scheduled, again when its interval changes.
   * A cron job passes `cron: { expression, timezone }` too: its gaps are
   * uneven (weekdays only, the first of the month), so it is stalled after
   * STALLED_INTERVALS of its own firings rather than of `intervalMs`.
   */
  expect(name, { label, intervalMs, cron = null, overrunAlert = true, stallAlert = true } = {}) {
    const job = this.job(name);
    const cronKey = cron ? `${cron.expression}|${cron.timezone || 'UTC'}` : null;
    if (!job.expected || job.intervalMs !== intervalMs || job.cronKey !== cronKey) job.expectedAt = this.now();
    Object.assign(job, {
      label: label || job.label, intervalMs: intervalMs || null, cron: cron || null, cronKey, overrunAlert, stallAlert, expected: true,
    });
    return job;
  }

  /**
   * When a quiet job counts as stalled: STALLED_INTERVALS intervals after
   * `quietSince`, or for a cron job its STALLED_INTERVALS-th firing after
   * it; either way at least STALLED_MIN_MS, plus the last run's duration for
   * a cron job (a long run that started at its firing isn't late yet). null
   * when a cron expression no longer parses.
   */
  stalledAt(job, quietSince) {
    if (!job.cron) return quietSince + Math.max(STALLED_INTERVALS * job.intervalMs, STALLED_MIN_MS);
    try {
      const cron = CronExpressionParser.parse(job.cron.expression, { tz: job.cron.timezone || 'UTC', currentDate: new Date(quietSince) });
      let firing = null;
      for (let i = 0; i < STALLED_INTERVALS; i++) firing = cron.next().toDate().getTime();
      const grace = Math.max(STALLED_MIN_MS, job.history.last()?.durationMs || 0);
      return Math.max(firing + grace, quietSince + STALLED_MIN_MS);
    } catch {
      return null;
    }
  }

  /**
   * The job no longer runs (turned off, schedule deleted). A run still going
   * keeps its entry, out of stats and alerts, so a re-declared job (turned
   * back on mid-run) still knows not to start a second run beside it.
   */
  forget(name) {
    const job = this.jobs.get(name);
    if (job?.running) job.expected = false;
    else this.jobs.delete(name);
  }

  /** How long a running mark holds before the run counts as abandoned (the stall threshold). */
  static abandonAfterMs(job) {
    return Math.max(STALLED_INTERVALS * (job.intervalMs || 0), STALLED_MIN_MS);
  }

  /** File a finished run. `manual` runs are timed but never count against the interval. */
  record(name, { startedAt, durationMs, manual = false, ok = true, error = null, items = null } = {}) {
    const job = this.job(name);
    const now = this.now();
    const record = {
      at: new Date(startedAt ?? now - (durationMs || 0)).toISOString(),
      durationMs,
      intervalMs: job.intervalMs,
      utilization: job.intervalMs ? durationMs / job.intervalMs : null,
      overrun: Boolean(job.intervalMs) && durationMs > job.intervalMs,
      manual,
      ok,
      error,
      items,
    };
    job.history.add(record, now);
    job.lastFinishedAt = now;
    this.notify(job, { record });
    return record;
  }

  /**
   * Time one run of `name`. A scheduled run that finds the previous run of
   * the same job still going returns `{ skipped: true, reason }` without
   * calling fn. A manual run always runs (someone asked for it). fn's error
   * is recorded and rethrown.
   */
  async track(name, { label, intervalMs, manual = false, items = null } = {}, fn) {
    const job = this.job(name);
    if (label) job.label = label;
    if (intervalMs) job.intervalMs = intervalMs;
    // A run that never returned (a hung read) must not block the job for
    // good: past the stall threshold its mark is dropped and this run goes
    // ahead. If the old run returns later, it no longer owns the mark.
    if (job.running && !manual && this.now() - job.running.startedAt > RunStats.abandonAfterMs(job)) {
      job.abandoned += 1;
      logger.warn(`${job.label}: the run started ${new Date(job.running.startedAt).toISOString()} never finished; starting a new one`);
      job.running = null;
    }
    if (job.running && !manual) {
      job.skipped += 1;
      job.lastSkippedAt = this.now();
      this.notify(job, { skipped: true });
      return { skipped: true, reason: `the previous ${job.label} run (started ${new Date(job.running.startedAt).toISOString()}) is still going` };
    }
    const run = { startedAt: this.now(), manual };
    // A manual run beside a scheduled one doesn't take over its "running" mark.
    const owns = !job.running;
    if (owns) job.running = run;
    try {
      const result = await fn();
      this.record(name, { startedAt: run.startedAt, durationMs: this.now() - run.startedAt, manual, items: items ? items(result) : null });
      return result;
    } catch (error) {
      this.record(name, { startedAt: run.startedAt, durationMs: this.now() - run.startedAt, manual, ok: false, error: error.message });
      throw error;
    } finally {
      // The job may have been forgotten (and re-declared) meanwhile.
      if (owns && job.running === run) job.running = null;
    }
  }

  static scheduled(job) {
    return job.history.records.filter((r) => !r.manual);
  }

  /**
   * Per job, what the alerts need:
   *  - overrun: 'raise' (the newest three scheduled runs each outlasted the
   *    interval), 'clear' (the newest finished in time, or none yet), or null
   *    (leave it: over the interval, but not three in a row)
   *  - stalled: no run has finished for STALLED_INTERVALS intervals, counted
   *    from when the job was declared (or this process started)
   */
  conditions() {
    const now = this.now();
    const out = [];
    for (const job of this.jobs.values()) {
      if (!job.expected || !job.intervalMs) continue;
      const scheduled = RunStats.scheduled(job);
      const last = scheduled[scheduled.length - 1] || null;
      let overrun = null;
      if (!last || !last.overrun) overrun = 'clear';
      else if (overrunStreak(scheduled)) overrun = 'raise';

      const quietSince = Math.max(job.lastFinishedAt || 0, job.expectedAt, this.startedAt);
      const stalledAt = this.stalledAt(job, quietSince);
      out.push({
        name: job.name,
        label: job.label,
        intervalMs: job.intervalMs,
        cron: job.cron,
        overrunAlert: job.overrunAlert,
        stallAlert: job.stallAlert,
        overrun,
        last,
        stalled: stalledAt !== null && now > stalledAt,
        quietMs: now - quietSince,
        lastFinishedAt: job.lastFinishedAt ? new Date(job.lastFinishedAt).toISOString() : null,
        runningSince: job.running ? new Date(job.running.startedAt).toISOString() : null,
      });
    }
    return out;
  }

  /** The System Status page's "Scheduled work" section. */
  stats() {
    const now = this.now();
    return [...this.jobs.values()].filter((job) => job.expected).map((job) => {
      const scheduled = RunStats.scheduled(job);
      const day = scheduled.filter((r) => Date.parse(r.at) >= now - 24 * HOUR_MS);
      const last = job.history.last();
      return {
        name: job.name,
        label: job.label,
        intervalMs: job.intervalMs,
        last: last && { at: last.at, durationMs: last.durationMs, utilization: last.utilization, overrun: last.overrun, manual: last.manual, ok: last.ok, error: last.error, items: last.items },
        running: job.running && { startedAt: new Date(job.running.startedAt).toISOString(), manual: job.running.manual },
        runs: day.length,
        overruns: day.filter((r) => r.overrun).length,
        failed: day.filter((r) => !r.ok).length,
        skipped: job.skipped,
        abandoned: job.abandoned,
        lastSkippedAt: job.lastSkippedAt ? new Date(job.lastSkippedAt).toISOString() : null,
      };
    }).sort((a, b) => a.label.localeCompare(b.label));
  }
}

const runStats = new RunStats();
module.exports = runStats;
module.exports.RunStats = RunStats;
module.exports.OVERRUN_STREAK = OVERRUN_STREAK;
module.exports.STALLED_INTERVALS = STALLED_INTERVALS;
module.exports.STALLED_MIN_MS = STALLED_MIN_MS;
