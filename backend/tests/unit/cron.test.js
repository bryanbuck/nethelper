/**
 * utils/cron: a schedule must be valid for our cron-parser and for the older
 * copy Bull times jobs with.
 */
const { parseCron } = require('../../src/utils/cron');
const { parseSchedule } = require('../../src/services/automation/nodes');

test.each(['0 2 * * *', '*/15 * * * *', '@hourly', '@daily', '0 2 * jan mon-fri', '0 2 L * *', '0 2 * * 1#2', ' 0 2 * * * '])(
  '%s is accepted',
  (expression) => expect(parseCron(expression, 'America/Chicago').next().toDate()).toBeInstanceOf(Date),
);

test.each(['H 2 * * *', 'H/15 * * * *', '@weekdays', '@weekends', '@minutely'])(
  '%s, which only our parser takes, is refused',
  (expression) => expect(() => parseCron(expression)).toThrow(/job scheduler can't run it/),
);

test.each(['', null, 'nope', '61 * * * *'])('%s is refused', (expression) => expect(() => parseCron(expression)).toThrow());

test('a huge expression is refused before Bull\'s unbounded parser sees it', () => {
  expect(() => parseCron(`${'*,'.repeat(50000)}* * * * *`)).toThrow(/too long/);
});

test('a Schedule trigger uses the same check', () => {
  expect(() => parseSchedule({ schedule: '@weekdays' })).toThrow(/invalid cron expression/);
});
