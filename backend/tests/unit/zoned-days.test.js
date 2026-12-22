const {
  isTimeZone, dayKeyOf, addDays, dayStart, splitByDay, HOUR_MS,
} = require('../../src/utils/zoned-days');

const at = (iso) => Date.parse(iso);
const length = (day, tz) => (dayStart(addDays(day, 1), tz) - dayStart(day, tz)) / HOUR_MS;

test('a day starts at local midnight, whatever the zone', () => {
  expect(dayStart('2026-12-22', 'UTC')).toBe(at('2026-12-22T00:00:00Z'));
  expect(dayStart('2026-12-22', 'America/New_York')).toBe(at('2026-12-22T05:00:00Z'));
  expect(dayStart('2026-12-22', 'Asia/Kolkata')).toBe(at('2026-12-21T18:30:00Z'));
  expect(dayStart('2026-12-22', 'Pacific/Kiritimati')).toBe(at('2026-12-21T10:00:00Z'));
  expect(dayStart('2026-12-22', 'Pacific/Pago_Pago')).toBe(at('2026-12-22T11:00:00Z'));
});

test('days on which the clocks change are 23 and 25 hours, also when midnight itself is skipped', () => {
  expect(length('2026-03-08', 'America/New_York')).toBe(23);
  expect(length('2026-11-01', 'America/New_York')).toBe(25);
  expect(length('2026-09-06', 'America/Santiago')).toBe(23); // 00:00 becomes 01:00
  expect(dayKeyOf(dayStart('2026-09-06', 'America/Santiago'), 'America/Santiago')).toBe('2026-09-06');
});

test('a span is cut at midnight and loses nothing', () => {
  const from = at('2026-12-22T04:59:30Z');
  expect(splitByDay(from, from + 60000, 'America/New_York')).toEqual([{ day: '2026-12-21', ms: 30000 }, { day: '2026-12-22', ms: 30000 }]);
  expect(splitByDay(from, from, 'UTC')).toEqual([]);
});

test('knows a time zone name from anything else', () => {
  expect(isTimeZone('Europe/Paris')).toBe(true);
  for (const bad of ['Mars/Olympus', '', null, 5, "UTC'; --"]) expect(isTimeZone(bad)).toBe(false);
});
