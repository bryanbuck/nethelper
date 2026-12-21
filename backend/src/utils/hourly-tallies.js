/**
 * Hourly tallies kept in memory and added to an hour's row in the database
 * every few minutes and at shutdown (INSERT ... ON CONFLICT DO UPDATE), so a
 * crash loses at most one flush interval and a restart nothing. The pattern
 * behind every bounded history NetHelper keeps (MULTI_VENDOR_ROADMAP.md §8l):
 * ping per device (ping-rollup.service.js), cloud API calls and job runs
 * (system-rollup.service.js).
 *
 * A subclass gives keyOf(tally), addInto(a, b) and write(chunk) (returns the
 * rows written). In memory, single instance.
 */
const logger = require('./logger');

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

const hourOf = (at) => Math.floor(new Date(at).getTime() / HOUR_MS) * HOUR_MS;

/** min/max that treat null as "none yet". */
const minOf = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));
const maxOf = (a, b) => (a == null ? b : b == null ? a : Math.max(a, b));

class HourlyTallies {
  /**
   * @param {{ name: string, flushMs?: number, keepUnwrittenMs?: number, writeChunk?: number }} options -
   *   name for log lines; a tally the database keeps refusing is dropped once
   *   its hour is keepUnwrittenMs old, so a long outage can't grow memory
   */
  constructor({ name, flushMs = 10 * 60 * 1000, keepUnwrittenMs = 6 * HOUR_MS, writeChunk = 2000 }) {
    this.name = name;
    this.flushMs = flushMs;
    this.keepUnwrittenMs = keepUnwrittenMs;
    this.writeChunk = writeChunk;
    this.tallies = new Map();
    this.timer = null;
    this.flushing = null;
    this.lastFlush = null;
  }

  /* eslint-disable class-methods-use-this, no-unused-vars */
  keyOf(tally) { throw new Error('keyOf not implemented'); }

  addInto(a, b) { throw new Error('addInto not implemented'); }

  async write(chunk) { throw new Error('write not implemented'); }
  /* eslint-enable class-methods-use-this, no-unused-vars */

  /** The tally for `key`, made by `create()` when there is none. */
  tally(key, create) {
    let t = this.tallies.get(key);
    if (!t) {
      t = create();
      this.tallies.set(key, t);
    }
    return t;
  }

  /** Unwritten tallies that pass `filter`. */
  pending(filter = () => true) {
    return [...this.tallies.values()].filter(filter);
  }

  /** Put tallies back (a failed write), adding to any newer ones for the same key. */
  restore(tallies, now = Date.now()) {
    let dropped = 0;
    for (const t of tallies) {
      if (now - t.hour > this.keepUnwrittenMs) {
        dropped += 1;
        continue;
      }
      const key = this.keyOf(t);
      const current = this.tallies.get(key);
      if (current) this.addInto(current, t);
      else this.tallies.set(key, { ...t });
    }
    if (dropped) logger.warn(`${this.name}: dropped ${dropped} hourly tally(ies) the database would not take for ${this.keepUnwrittenMs / HOUR_MS} hours`);
  }

  /**
   * Write every tally, adding to rows already there. A failed write keeps the
   * tallies for the next flush. Never throws; concurrent calls share one write.
   */
  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      const taken = [...this.tallies.values()];
      this.tallies = new Map();
      if (!taken.length) return { written: 0 };
      let written = 0;
      for (let i = 0; i < taken.length; i += this.writeChunk) {
        const chunk = taken.slice(i, i + this.writeChunk);
        try {
          written += await this.write(chunk);
        } catch (error) {
          logger.warn(`${this.name}: could not write ${chunk.length} hourly tally(ies): ${error.message}`);
          this.restore(chunk);
        }
      }
      this.lastFlush = { at: new Date().toISOString(), tallies: taken.length, written };
      logger.debug(`${this.name}: wrote ${written} hourly row(s)`);
      return { written };
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.flush(), this.flushMs);
    this.timer.unref?.();
  }

  /** Stop the timer and write what is left (shutdown). */
  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    // A write already running took its tallies before the newest ones.
    if (this.flushing) await this.flushing;
    await this.flush();
  }
}

module.exports = {
  HourlyTallies, hourOf, minOf, maxOf, HOUR_MS, DAY_MS,
};
