/**
 * One log line when something starts failing and one when it works again,
 * instead of one per run: a switch that is switched off would otherwise fill
 * the log with the same line all day. The repeats go to `debug`. A different
 * kind of failure (unreachable, then a refused login) is news and is logged.
 * In memory: after a restart the first failure is logged again.
 */
const logger = require('./logger');

/** "connect EHOSTUNREACH 10.0.0.1:443" and a later port or address in the text are one failure. */
const kindOf = (message) => /\bE[A-Z]{4,}\b/.exec(message)?.[0] || message;

/** @param {string} scope - what the lines begin with, e.g. "topology" */
function createFailureLog(scope) {
  const failing = new Map(); // key -> { kind, times }
  return {
    failed(key, what, message) {
      const text = String(message);
      const kind = kindOf(text);
      const before = failing.get(key);
      const news = before?.kind !== kind;
      failing.set(key, { kind, times: (before?.times || 0) + 1 });
      if (news) logger.warn(`${scope}: ${what} failed: ${text} (not repeated until this changes)`);
      else logger.debug(`${scope}: ${what} failed again: ${text}`);
    },
    ok(key, what) {
      const before = failing.get(key);
      if (!before) return;
      failing.delete(key);
      logger.info(`${scope}: ${what} works again after ${before.times} failed ${before.times === 1 ? 'try' : 'tries'}`);
    },
  };
}

module.exports = { createFailureLog };
