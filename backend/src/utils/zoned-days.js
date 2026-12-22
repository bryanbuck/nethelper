/**
 * Calendar days in a named time zone, as 'YYYY-MM-DD' keys, without a date
 * library: a day's start is searched for rather than computed, so 23- and
 * 25-hour days (and zones whose clocks change at midnight) come out right.
 */
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

const formatters = new Map();
function formatterOf(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Is this a time zone name Node knows? */
function isTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(timeZone)) return false;
  try {
    formatterOf(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The day key of a moment in a time zone. */
function dayKeyOf(at, timeZone) {
  const parts = formatterOf(timeZone).formatToParts(new Date(at));
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The key `n` days after (or before) a day key. */
function addDays(key, n) {
  return new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

const starts = new Map();
/** The first moment (ms) of a day in a time zone. */
function dayStart(key, timeZone) {
  const cacheKey = `${timeZone}|${key}`;
  if (starts.has(cacheKey)) return starts.get(cacheKey);
  const utc = Date.parse(`${key}T00:00:00Z`);
  let lo = utc - 15 * HOUR_MS; // before the day in every zone
  let hi = utc + 15 * HOUR_MS; // in the day, or after its start, in every zone
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (dayKeyOf(mid, timeZone) >= key) hi = mid;
    else lo = mid;
  }
  if (starts.size > 2000) starts.clear();
  starts.set(cacheKey, hi);
  return hi;
}

/** [from, to) cut at every midnight in the time zone: [{ day, ms }], oldest first. */
function splitByDay(from, to, timeZone) {
  const parts = [];
  let at = from;
  while (at < to) {
    const day = dayKeyOf(at, timeZone);
    const end = Math.min(to, dayStart(addDays(day, 1), timeZone));
    parts.push({ day, ms: end - at });
    at = end;
  }
  return parts;
}

module.exports = {
  isTimeZone, dayKeyOf, addDays, dayStart, splitByDay, HOUR_MS, DAY_MS,
};
