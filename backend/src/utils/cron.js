/**
 * Cron expressions users type (backup, app backup and automation schedules).
 *
 * Two copies of cron-parser are installed: ours, and the older one Bull uses
 * to time repeatable jobs. They disagree: ours takes `H 2 * * *`, `@weekdays`
 * or `@minutely`, which Bull refuses, so such a schedule would be saved and
 * never run. Bull's copy also has no size limit (a huge expression exhausts
 * the heap: the 2026-12 cron-parser advisory); ours refuses anything over
 * 1024 characters.
 *
 * So an expression goes through ours first, then Bull's. Call this before an
 * expression is saved and before it is handed to a Bull `repeat`, including
 * one read back from the database.
 */
const { createRequire } = require('module');
const { CronExpressionParser } = require('cron-parser');

// Whatever Bull itself resolves, so this stays right when Bull is updated.
const bullParser = createRequire(require.resolve('bull'))('cron-parser');
const parseLikeBull = bullParser.parseExpression
  || ((expression, options) => bullParser.CronExpressionParser.parse(expression, options));

/**
 * @param {string} expression
 * @param {string} [timezone]
 * @returns {import('cron-parser').CronExpression}
 * @throws {Error} when either parser refuses it, or it never fires
 */
function parseCron(expression, timezone) {
  const tz = timezone || 'UTC';
  const text = String(expression ?? '').trim();
  if (!text) throw new Error('the expression is empty');
  const cron = CronExpressionParser.parse(text, { tz });
  try {
    parseLikeBull(text, { tz }).next();
  } catch (error) {
    throw new Error(`the job scheduler can't run it (${error.message}); use the five standard fields, for example "0 2 * * 1-5"`);
  }
  return cron;
}

module.exports = { parseCron };
