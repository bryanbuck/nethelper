/**
 * Run timing for recurring jobs (services/run-stats.js): the overlap guard,
 * the overrun streak, and a job that stops running.
 */
const { RunStats, STALLED_MIN_MS } = require('../../src/services/run-stats');

const MIN = 60 * 1000;
const T0 = Date.parse('2026-11-13T12:00:00Z');

function setup(intervalMs = 5 * MIN) {
  const clock = { at: T0 };
  const stats = new RunStats({ now: () => clock.at });
  stats.expect('refreshStatuses', { label: 'Cloud status refresh', intervalMs });
  const run = (durationMs, opts = {}) => stats.track('refreshStatuses', opts, async () => { clock.at += durationMs; return { devices: 3 }; });
  const condition = () => stats.conditions().find((c) => c.name === 'refreshStatuses');
  return { clock, stats, run, condition };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('a run is timed against its interval', async () => {
  const { stats, run } = setup();
  await expect(run(2 * MIN, { items: (r) => r.devices })).resolves.toEqual({ devices: 3 });
  const [job] = stats.stats();
  expect(job).toMatchObject({ label: 'Cloud status refresh', intervalMs: 5 * MIN, runs: 1, overruns: 0, failed: 0, skipped: 0, running: null });
  expect(job.last).toMatchObject({ durationMs: 2 * MIN, utilization: 0.4, overrun: false, ok: true, items: 3 });
});

test('a scheduled run is skipped while the last one is still going', async () => {
  const { stats } = setup();
  const hold = deferred();
  const fn = jest.fn(() => hold.promise);
  const first = stats.track('refreshStatuses', {}, fn);
  const second = await stats.track('refreshStatuses', {}, fn);
  expect(second).toMatchObject({ skipped: true });
  expect(second.reason).toMatch(/still going/);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(stats.stats()[0]).toMatchObject({ skipped: 1, running: { manual: false } });

  hold.resolve('done');
  await expect(first).resolves.toBe('done');
  // Free again.
  await expect(stats.track('refreshStatuses', {}, async () => 'next')).resolves.toBe('next');
});

test('a manual run is never skipped, and never counts against the interval', async () => {
  const { stats, clock, condition } = setup();
  const hold = deferred();
  const scheduled = stats.track('refreshStatuses', {}, () => hold.promise);
  await expect(stats.track('refreshStatuses', { manual: true }, async () => { clock.at += 20 * MIN; return 'manual'; })).resolves.toBe('manual');
  // The scheduled run is still the one marked running.
  expect(stats.stats()[0].running).toMatchObject({ manual: false });
  hold.resolve();
  await scheduled;
  expect(stats.stats()[0]).toMatchObject({ skipped: 0 });

  for (let i = 0; i < 3; i += 1) {
    await stats.track('refreshStatuses', { manual: true }, async () => { clock.at += 20 * MIN; });
  }
  expect(condition().overrun).not.toBe('raise');
});

test('a failing run is recorded, rethrown, and frees the job', async () => {
  const { stats, clock } = setup();
  await expect(stats.track('refreshStatuses', {}, async () => { clock.at += MIN; throw new Error('cloud said no'); }))
    .rejects.toThrow('cloud said no');
  expect(stats.stats()[0]).toMatchObject({ failed: 1, running: null });
  expect(stats.stats()[0].last).toMatchObject({ ok: false, error: 'cloud said no' });
});

test('overrun: three scheduled runs in a row over the interval, cleared by the first in time', async () => {
  const { run, condition } = setup();
  expect(condition().overrun).toBe('clear');
  await run(6 * MIN);
  await run(7 * MIN);
  expect(condition().overrun).toBeNull();
  await run(8 * MIN);
  expect(condition()).toMatchObject({ overrun: 'raise', last: { durationMs: 8 * MIN } });
  await run(2 * MIN);
  expect(condition().overrun).toBe('clear');
});

test('stalled: nothing finished for three intervals, counted from when the job was declared', async () => {
  const { clock, run, condition } = setup();
  clock.at += 14 * MIN;
  expect(condition().stalled).toBe(false);
  clock.at += 2 * MIN;
  expect(condition()).toMatchObject({ stalled: true, lastFinishedAt: null });

  await run(MIN);
  expect(condition().stalled).toBe(false);
  clock.at += 16 * MIN;
  expect(condition().stalled).toBe(true);
});

test('a run that never returns stalls its job, and says since when it has been running', async () => {
  const { clock, stats, condition } = setup();
  const started = new Date(clock.at).toISOString();
  stats.track('refreshStatuses', {}, () => new Promise(() => {}));
  clock.at += 16 * MIN;
  expect(condition()).toMatchObject({ stalled: true, runningSince: started });
});

test('a short interval still gets a few minutes before it counts as stalled', () => {
  const { clock, condition } = setup(MIN);
  clock.at += 4 * MIN;
  expect(condition().stalled).toBe(false);
  clock.at += STALLED_MIN_MS;
  expect(condition().stalled).toBe(true);
});

test('a changed interval restarts the stall clock; a forgotten job reports nothing', () => {
  const { clock, stats, condition } = setup();
  clock.at += 20 * MIN;
  expect(condition().stalled).toBe(true);
  stats.expect('refreshStatuses', { label: 'Cloud status refresh', intervalMs: 10 * MIN });
  expect(condition().stalled).toBe(false);
  stats.forget('refreshStatuses');
  expect(stats.conditions()).toEqual([]);
  expect(stats.stats()).toEqual([]);
});

test('a job that was never declared is timed but raises nothing', async () => {
  const stats = new RunStats({ now: () => T0 });
  await stats.track('one-off', {}, async () => 1);
  expect(stats.conditions()).toEqual([]);
});

test('a run that never returns is abandoned at the stall threshold, and the next one goes ahead', async () => {
  const { stats, clock } = setup();
  const hung = deferred();
  const first = stats.track('refreshStatuses', {}, () => hung.promise);
  // Within the threshold: still skipped.
  clock.at += 10 * MIN;
  await expect(stats.track('refreshStatuses', {}, async () => 'early')).resolves.toMatchObject({ skipped: true });
  // Past it (3 intervals, at least STALLED_MIN_MS): the mark is dropped.
  clock.at += Math.max(3 * 5 * MIN, STALLED_MIN_MS);
  const hold = deferred();
  const second = stats.track('refreshStatuses', {}, () => hold.promise);
  expect(stats.stats()[0]).toMatchObject({ abandoned: 1, running: { startedAt: new Date(clock.at).toISOString() } });
  // The hung run finishing late doesn't clear the new run's mark.
  hung.resolve('late');
  await first;
  expect(stats.stats()[0].running).toMatchObject({ startedAt: new Date(clock.at).toISOString() });
  await expect(stats.track('refreshStatuses', {}, async () => 'third')).resolves.toMatchObject({ skipped: true });
  hold.resolve('done');
  await expect(second).resolves.toBe('done');
});

test('turning a job off and on during a run keeps the overlap guard', async () => {
  const { stats } = setup();
  const hold = deferred();
  const first = stats.track('refreshStatuses', {}, () => hold.promise);
  stats.forget('refreshStatuses');
  // Off: out of stats and alerts while its last run finishes.
  expect(stats.stats()).toEqual([]);
  expect(stats.conditions()).toEqual([]);
  stats.expect('refreshStatuses', { label: 'Cloud status refresh', intervalMs: 5 * MIN });
  const fn = jest.fn(async () => 'beside');
  await expect(stats.track('refreshStatuses', {}, fn)).resolves.toMatchObject({ skipped: true });
  expect(fn).not.toHaveBeenCalled();
  hold.resolve('done');
  await first;
  // Forgotten when idle: the entry goes.
  stats.forget('refreshStatuses');
  expect(stats.jobs.has('refreshStatuses')).toBe(false);
});

describe('cron jobs: stalled after three of their own firings', () => {
  const at = (iso) => Date.parse(iso);
  // T0 is Friday 2026-11-13 12:00 UTC; the schedule runs at 02:00 on weekdays.
  function cronSetup() {
    const clock = { at: T0 };
    const stats = new RunStats({ now: () => clock.at });
    stats.expect('config-backup:s1', {
      label: 'Config backup schedule "Nightly"', intervalMs: 24 * 60 * MIN, cron: { expression: '0 2 * * 1-5', timezone: 'UTC' },
    });
    const condition = () => stats.conditions().find((c) => c.name === 'config-backup:s1');
    return { clock, stats, condition };
  }

  test('a weekend gap is not a stall', () => {
    const { clock, condition } = cronSetup();
    clock.at = at('2026-11-16T12:00:00Z'); // Monday noon: three 24 h intervals, one firing
    expect(condition().stalled).toBe(false);
    clock.at = at('2026-11-18T02:05:00Z'); // Wednesday's firing, within the grace
    expect(condition().stalled).toBe(false);
    clock.at = at('2026-11-18T02:11:00Z');
    expect(condition()).toMatchObject({ stalled: true, cron: { expression: '0 2 * * 1-5', timezone: 'UTC' } });
  });

  test('a finished run starts the count again, with its duration as grace', async () => {
    const { clock, stats, condition } = cronSetup();
    clock.at = at('2026-11-16T02:00:00Z');
    await stats.track('config-backup:s1', {}, async () => { clock.at += 30 * MIN; });
    clock.at = at('2026-11-19T02:20:00Z'); // Thursday: third firing after Monday's run, inside 30 min
    expect(condition().stalled).toBe(false);
    clock.at = at('2026-11-19T02:31:00Z');
    expect(condition().stalled).toBe(true);
  });

  test('a cron that no longer parses never counts as stalled', () => {
    const { clock, stats, condition } = cronSetup();
    stats.expect('config-backup:s1', { label: 'x', intervalMs: 60 * MIN, cron: { expression: 'not a cron', timezone: 'UTC' } });
    clock.at += 365 * 24 * 60 * MIN;
    expect(condition().stalled).toBe(false);
  });
});
