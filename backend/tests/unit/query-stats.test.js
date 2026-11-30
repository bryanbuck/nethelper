/**
 * utils/query-stats: slow database queries for System Status.
 */
const { QueryStats, shorten } = require('../../src/utils/query-stats');

const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-11-13T12:00:00Z');

function setup() {
  const clock = { at: T0 };
  return { clock, stats: new QueryStats({ thresholdMs: 500, now: () => clock.at }) };
}

test('counts every query, keeps only the slow ones', () => {
  const { stats } = setup();
  stats.record('SELECT 1', 3);
  stats.record('SELECT "id" FROM "DeviceEvent" WHERE "deviceId" = $1', 499);
  stats.record('SELECT "id" FROM "DeviceEvent" WHERE "type" LIKE $1', 500);
  expect(stats.stats()).toMatchObject({
    thresholdMs: 500, queries: 3, slowSinceStart: 1, slowLastHour: 1, slowLastDay: 1,
    slowest: [{ durationMs: 500, query: 'SELECT "id" FROM "DeviceEvent" WHERE "type" LIKE $1' }],
  });
});

test('the hour and the day roll off; the slowest five of the day are listed, slowest first', () => {
  const { stats, clock } = setup();
  for (const ms of [600, 900, 700, 5000, 800, 1200]) stats.record(`q${ms}`, ms);
  clock.at += 2 * HOUR;
  stats.record('later', 650);
  let s = stats.stats();
  expect(s).toMatchObject({ slowLastHour: 1, slowLastDay: 7 });
  expect(s.slowest.map((q) => q.durationMs)).toEqual([5000, 1200, 900, 800, 700]);

  clock.at += 23 * HOUR;
  s = stats.stats();
  expect(s).toMatchObject({ slowLastHour: 0, slowLastDay: 1, slowSinceStart: 7 });
  expect(s.slowest.map((q) => q.query)).toEqual(['later']);
});

test('memory is bounded', () => {
  const { stats } = setup();
  for (let i = 0; i < 2000; i += 1) stats.record('q', 1000);
  expect(stats.slow.length).toBe(500);
  expect(stats.stats().slowSinceStart).toBe(2000);
});

test('a statement is kept as one bounded line', () => {
  expect(shorten('SELECT  a,\n   b\nFROM t')).toBe('SELECT a, b FROM t');
  const long = shorten(`SELECT ${'x, '.repeat(400)}`);
  expect(long.length).toBe(301);
  expect(long.endsWith('…')).toBe(true);
  expect(shorten(null)).toBe('');
});
