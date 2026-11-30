/**
 * The ping sweep's rules, and when to loosen them (ping-monitor.service.js).
 *
 * A device that answers costs milliseconds. A silent one costs its whole
 * allowance: at the normal rules 3 pings x 2 s plus two 1 s gaps, 8 s of one
 * slot, so 150 devices going silent together fill a 60 s sweep on 20 slots.
 * A sweep that outlasts its interval delays the next one, and "offline after
 * 3 missed checks" stops meaning 3 minutes.
 *
 * So the sweep projects, before every ping, whether the devices left fit in
 * the time left, and takes the mildest level that does. The offline rule is
 * not one of the things that change: a device still has to miss
 * `failureThreshold` sweeps in a row.
 *
 * Pure: the clock is passed in.
 */

const GAP_MS = 1000;
// Part of the interval a sweep plans to use; the rest absorbs what the
// projection can't see (database writes, a slow reply).
const BUDGET_SHARE = 0.9;
// How many devices' worth of the last sweep's miss rate the projection starts
// with, before this sweep's own first results outweigh it.
const PRIOR_WEIGHT = 10;
// `ping -W` takes whole seconds on older iputils, so 1 s is the floor.
const MIN_TIMEOUT_SEC = 1;

/**
 * The levels this configuration has, mildest first. Levels that would change
 * nothing (retries already 0, timeout already 1 s, no extra slots) are left out.
 * @param {{ timeout: number, retries: number, concurrency: number,
 *   maxConcurrency?: number, adaptive?: boolean }} config
 */
function sweepLevels(config) {
  const attempts = config.retries + 1;
  const fastTimeout = Math.min(config.timeout, MIN_TIMEOUT_SEC);
  const all = [
    { name: 'normal', attempts, gapMs: GAP_MS, timeout: config.timeout, slots: config.concurrency },
    { name: 'reduced', attempts: Math.min(attempts, 2), gapMs: 0, timeout: config.timeout, slots: config.concurrency },
    { name: 'fast', attempts: 1, gapMs: 0, timeout: fastTimeout, slots: config.concurrency },
    { name: 'fast+', attempts: 1, gapMs: 0, timeout: fastTimeout, slots: Math.max(config.concurrency, config.maxConcurrency || 0) },
  ];
  if (config.adaptive === false) return all.slice(0, 1);
  const same = (a, b) => a.attempts === b.attempts && a.gapMs === b.gapMs && a.timeout === b.timeout && a.slots === b.slots;
  return all.filter((level, i) => i === 0 || !same(level, all[i - 1]));
}

/** What one silent device costs a slot, in ms. A device already offline gets one ping at any level. */
function silentCostMs(level, alreadyOffline = false) {
  const attempts = alreadyOffline ? 1 : level.attempts;
  return attempts * level.timeout * 1000 + (attempts - 1) * level.gapMs;
}

const ORDER = { online: 0, warning: 2, offline: 3 };
const rank = (device) => ORDER[device.pingStatus] ?? 1;

/**
 * Devices that answered last time first, the ones already offline last: what
 * is up is confirmed in the sweep's first seconds whatever the rest costs.
 */
function sweepOrder(devices) {
  return devices
    .map((device, index) => ({ device, index }))
    .sort((a, b) => rank(a.device) - rank(b.device) || a.index - b.index)
    .map((entry) => entry.device);
}

/**
 * One sweep's plan. The sweep reports each device's first ping (`firstResult`)
 * and its completion (`finished`); `level()` answers with the rules to use now.
 * The level only ever tightens within a sweep; the next sweep starts over,
 * seeded with this one's miss rate.
 *
 * @param {Object} options
 * @param {Object} options.config - the ping monitor's config
 * @param {Object[]} options.devices - the devices to ping (`pingStatus` read)
 * @param {number} [options.priorMissRate] - the last sweep's `missRate()`
 * @param {() => number} [options.now]
 */
function createSweepPlan({ config, devices, priorMissRate = 0, now = Date.now }) {
  const levels = sweepLevels(config);
  const budgetMs = config.interval * BUDGET_SHARE;
  const startedAt = now();
  const left = { offline: 0, other: 0 };
  for (const device of devices) left[device.pingStatus === 'offline' ? 'offline' : 'other'] += 1;
  const first = { done: 0, missed: 0 };
  const changes = [];
  let index = 0;

  // Of the devices that weren't already offline, the share whose first ping
  // went unanswered.
  const missRate = () => (first.missed + priorMissRate * PRIOR_WEIGHT) / (first.done + PRIOR_WEIGHT);

  const projectedMs = (level) => (
    left.offline * silentCostMs(level, true) + left.other * missRate() * silentCostMs(level)
  ) / level.slots;

  function level() {
    const elapsed = now() - startedAt;
    let pick = index;
    while (pick < levels.length - 1 && elapsed + projectedMs(levels[pick]) > budgetMs) pick += 1;
    if (pick !== index) {
      index = pick;
      changes.push({ level: levels[pick].name, afterMs: elapsed, remaining: left.offline + left.other, missRate: missRate() });
    }
    return levels[index];
  }

  return {
    levels,
    budgetMs,
    order: sweepOrder(devices),
    level,
    /** A device's first ping came back. Devices already offline don't count: they are expected to be silent. */
    firstResult(device, alive) {
      if (device.pingStatus === 'offline') return;
      first.done += 1;
      if (!alive) first.missed += 1;
    },
    finished(device) {
      const key = device.pingStatus === 'offline' ? 'offline' : 'other';
      if (left[key] > 0) left[key] -= 1;
    },
    missRate,
    /** The tightest level this sweep reached. */
    mode: () => levels[index].name,
    atFloor: () => index === levels.length - 1,
    changes: () => changes,
  };
}

module.exports = { sweepLevels, silentCostMs, sweepOrder, createSweepPlan, BUDGET_SHARE, GAP_MS };
