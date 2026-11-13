/**
 * How the ping sweep is doing: one record per sweep in memory (24 hours,
 * single instance, gone on restart), and the figures System Status and the
 * two ping-monitor alerts are built from. Everything but the history class is
 * a pure function.
 */
const { sweepLevels, silentCostMs } = require('./ping-sweep-plan');

const HOUR_MS = 60 * 60 * 1000;
const HISTORY_MS = 24 * HOUR_MS;
const MAX_RECORDS = 5000;

// Sweeps in a row over the interval before `ping.sweep-overrun` opens.
const OVERRUN_STREAK = 3;
// `ping.capacity`: the median sweep over this window uses this share of the
// interval. A median over hours ignores an outage and catches what stays:
// too many devices that never answer, or too short an interval for the fleet.
const CAPACITY_WINDOW_MS = 6 * HOUR_MS;
const CAPACITY_RAISE = 0.7;
const CAPACITY_CLEAR = 0.6;
const TIGHTENED_RAISE = 0.5;
const TIGHTENED_CLEAR = 0.25;
// A sweep starting this much after its slot counts as late.
const LATE_MS = 5000;
const TREND_DAYS = 30;
// A projection further out than this is not worth a number.
const TREND_MAX_WEEKS = 520;

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
const median = (values) => percentile(values, 0.5);

class SweepHistory {
  constructor() {
    this.records = [];
  }

  add(record, now = Date.now()) {
    this.records.push(record);
    const cutoff = now - HISTORY_MS;
    while (this.records.length > MAX_RECORDS || (this.records.length && Date.parse(this.records[0].at) < cutoff)) {
      this.records.shift();
    }
  }

  since(ms, now = Date.now()) {
    const cutoff = now - ms;
    return this.records.filter((r) => Date.parse(r.at) >= cutoff);
  }

  last() {
    return this.records[this.records.length - 1] || null;
  }

  clear() {
    this.records = [];
  }
}

/** Median and 95th percentile share of the interval, over some sweeps. */
function utilization(records) {
  const values = records.map((r) => r.utilization).filter(Number.isFinite);
  return { sweeps: values.length, median: median(values), p95: percentile(values, 0.95) };
}

/** The newest sweeps all ran past the interval. */
function overrunStreak(records, streak = OVERRUN_STREAK) {
  if (records.length < streak) return false;
  return records.slice(-streak).every((r) => r.overrun);
}

/**
 * The capacity alert's verdict: 'raise', 'clear', or null (leave it as it is:
 * between the thresholds, or not enough history yet to say). Two signs of a
 * standing load, over the window: the median sweep uses most of the interval,
 * or most sweeps only fit because they loosened their rules (`tightened`: the
 * share of sweeps not on the normal rules). `ready` is false until the
 * history covers the whole window.
 */
function capacityVerdict(records, { now = Date.now(), intervalMs, windowMs = CAPACITY_WINDOW_MS } = {}) {
  const oldest = records[0];
  const ready = Boolean(oldest) && Date.parse(oldest.at) <= now - windowMs + 2 * intervalMs;
  const cutoff = now - windowMs;
  const recent = records.filter((r) => Date.parse(r.at) >= cutoff);
  const value = median(recent.map((r) => r.utilization).filter(Number.isFinite));
  const tightened = recent.length ? recent.filter((r) => r.mode !== 'normal').length / recent.length : 0;
  let verdict = null;
  if (ready && value != null) {
    if (value >= CAPACITY_RAISE || tightened >= TIGHTENED_RAISE) verdict = 'raise';
    else if (value < CAPACITY_CLEAR && tightened < TIGHTENED_CLEAR) verdict = 'clear';
  }
  return { ready, median: value, tightened, verdict };
}

/**
 * What the configuration can take, in devices.
 *  - outageNormal: going silent together at the normal rules without a sweep
 *    outlasting the interval
 *  - outageFast: the same at the tightest level (null when adaptive is off)
 *  - standingOffline: already offline (one ping each, every sweep)
 */
function headroom(config) {
  const levels = sweepLevels(config);
  const fits = (level, alreadyOffline) => Math.floor((config.interval * level.slots) / silentCostMs(level, alreadyOffline));
  const floor = levels[levels.length - 1];
  return {
    outageNormal: fits(levels[0], false),
    outageFast: levels.length > 1 ? fits(floor, false) : null,
    standingOffline: fits(levels[0], true),
  };
}

/** Part of every sweep spent on devices that are already offline, in ms. */
function standingOfflineMs(config, offline) {
  const [normal] = sweepLevels(config);
  return Math.round((offline * silentCostMs(normal, true)) / normal.slots);
}

/**
 * Where the standing load is heading. An estimate: it assumes devices keep
 * being added at the last 30 days' rate and that the same share of them stays
 * offline. `weeksToLimit` is when offline devices alone would use the capacity
 * alert's share of the interval; null when nothing points there.
 */
function trend(config, { total, offline, added, addedWatched }) {
  const perWeek = (added * 7) / TREND_DAYS;
  const limit = headroom(config).standingOffline * CAPACITY_RAISE;
  const offlineShare = total ? offline / total : 0;
  const growth = perWeek * offlineShare;
  let weeksToLimit = null;
  if (offline >= limit) weeksToLimit = 0;
  else if (growth > 0) {
    const weeks = (limit - offline) / growth;
    if (weeks <= TREND_MAX_WEEKS) weeksToLimit = Math.ceil(weeks);
  }
  return { days: TREND_DAYS, added, addedWatched, perWeek: Math.round(perWeek * 10) / 10, weeksToLimit };
}

module.exports = {
  SweepHistory,
  percentile,
  median,
  utilization,
  overrunStreak,
  capacityVerdict,
  headroom,
  standingOfflineMs,
  trend,
  HOUR_MS,
  HISTORY_MS,
  OVERRUN_STREAK,
  CAPACITY_WINDOW_MS,
  CAPACITY_RAISE,
  CAPACITY_CLEAR,
  LATE_MS,
  TREND_DAYS,
};
