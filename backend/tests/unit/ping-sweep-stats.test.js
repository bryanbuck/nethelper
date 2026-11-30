/**
 * Sweep history, capacity and trend figures (services/ping-sweep-stats.js).
 */
const stats = require('../../src/services/ping-sweep-stats');

const config = { timeout: 2, retries: 2, interval: 60000, concurrency: 20, maxConcurrency: 40, adaptive: true };
const NOW = Date.parse('2026-11-13T12:00:00Z');
const sweep = (minutesAgo, over = {}) => ({
  at: new Date(NOW - minutesAgo * 60000).toISOString(), durationMs: 6000, utilization: 0.1, overrun: false, mode: 'normal', ...over,
});
const sweeps = (count, over, startMinutesAgo = count) => Array.from({ length: count }, (_, i) => sweep(startMinutesAgo - i, over));

test('the history keeps 24 hours', () => {
  const history = new stats.SweepHistory();
  history.add(sweep(25 * 60), NOW);
  history.add(sweep(23 * 60), NOW);
  history.add(sweep(1), NOW);
  expect(history.records).toHaveLength(2);
  expect(history.since(stats.HOUR_MS, NOW)).toHaveLength(1);
  expect(history.last().at).toBe(sweep(1).at);
});

test('median and p95 of the interval used', () => {
  const records = [0.1, 0.2, 0.3, 0.4, 2].map((utilization) => sweep(1, { utilization }));
  expect(stats.utilization(records)).toEqual({ sweeps: 5, median: 0.3, p95: 2 });
  expect(stats.utilization([])).toEqual({ sweeps: 0, median: null, p95: null });
});

test('an overrun streak is the newest three, all over the interval', () => {
  const over = sweep(1, { overrun: true });
  expect(stats.overrunStreak([over, over])).toBe(false);
  expect(stats.overrunStreak([sweep(4), over, over, over])).toBe(true);
  expect(stats.overrunStreak([over, over, over, sweep(1)])).toBe(false);
});

describe('the capacity verdict', () => {
  const opts = { now: NOW, intervalMs: 60000 };

  test('says nothing until the history covers the window', () => {
    const verdict = stats.capacityVerdict(sweeps(120, { utilization: 0.9 }), opts);
    expect(verdict).toMatchObject({ ready: false, verdict: null, median: 0.9 });
  });

  test('raises on a standing load, clears well under it, and holds in between', () => {
    expect(stats.capacityVerdict(sweeps(360, { utilization: 0.75 }), opts).verdict).toBe('raise');
    expect(stats.capacityVerdict(sweeps(360, { utilization: 0.65 }), opts).verdict).toBeNull();
    expect(stats.capacityVerdict(sweeps(360, { utilization: 0.2 }), opts).verdict).toBe('clear');
  });

  test('an outage inside the window does not raise it', () => {
    const records = [...sweeps(300, {}, 360), ...sweeps(60, { utilization: 0.95, mode: 'fast' }, 60)];
    expect(stats.capacityVerdict(records, opts).verdict).toBe('clear');
  });

  test('sweeps that mostly needed loosened rules are a standing load too', () => {
    const verdict = stats.capacityVerdict(sweeps(360, { utilization: 0.5, mode: 'fast' }), opts);
    expect(verdict).toMatchObject({ verdict: 'raise', tightened: 1 });
  });
});

test('headroom, in devices, for the defaults', () => {
  expect(stats.headroom(config)).toEqual({ outageNormal: 150, outageFast: 2400, standingOffline: 600 });
  expect(stats.headroom({ ...config, adaptive: false }).outageFast).toBeNull();
  expect(stats.standingOfflineMs(config, 300)).toBe(30000);
});

describe('the trend', () => {
  test('no projection without growth or without offline devices', () => {
    expect(stats.trend(config, { total: 200, offline: 20, added: 0, addedWatched: 0 }).weeksToLimit).toBeNull();
    expect(stats.trend(config, { total: 200, offline: 0, added: 60, addedWatched: 60 }).weeksToLimit).toBeNull();
  });

  test('weeks until offline devices alone use the alert\'s share of the interval', () => {
    // limit 420 offline; 30 added in 30 days = 7/week, half of the fleet offline = 3.5 more offline a week
    const t = stats.trend(config, { total: 200, offline: 100, added: 30, addedWatched: 25 });
    expect(t).toMatchObject({ added: 30, addedWatched: 25, perWeek: 7, weeksToLimit: 92 });
  });

  test('already there is zero weeks; too far out is no number', () => {
    expect(stats.trend(config, { total: 900, offline: 500, added: 5, addedWatched: 0 }).weeksToLimit).toBe(0);
    expect(stats.trend(config, { total: 10000, offline: 1, added: 1, addedWatched: 0 }).weeksToLimit).toBeNull();
  });
});
