/**
 * What every report shares: its period and filters, the error it answers a bad
 * request with, and the one result shape the page, CSV and print read:
 *
 *   { id, title, description, generatedAt, period, filters, notes: [text],
 *     headline: [{ key, label, value, kind, detail, tone }],
 *     series: [{ key, title, points }],
 *     tables: [{ key, title, note, columns: [{ key, label, kind }], rows, empty }] }
 *
 * `saved: true` marks a month served as it was saved (monthly-summary.js).
 * Kinds: text | number | percent | duration (seconds) | date | device
 * ({ id, name }, id null once deleted) | shares (seconds per status).
 */
const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../../config/database');
const { VENDORS } = require('../../constants/vendors');
const { WATCHED_TYPE } = require('../../constants/watched-devices');
const { classWhere } = require('../../utils/device-filters');
const { addDays, dayKeyOf, dayStart } = require('../../utils/zoned-days');

const NO_SITE = '__none__';
const NO_SITE_LABEL = 'No site';
const PERIODS = {
  '7d': { label: 'Last 7 days', days: 7 },
  '30d': { label: 'Last 30 days', days: 30 },
  '90d': { label: 'Last 90 days', days: 90 },
  '12m': { label: 'Last 12 months', days: 365 },
};
const DEFAULT_PERIOD = '30d';
const CLASSES = ['network', 'watched'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPE_LABELS = {
  access_point: 'Access points', switch: 'Switches', gateway: 'Gateways', controller: 'Controllers', other: 'Other', [WATCHED_TYPE]: 'Watched devices',
};

class ReportError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ReportError';
    this.statusCode = statusCode;
  }
}

/**
 * A period name as days in the report time zone (both ends included) and as
 * moments. `7d|30d|90d|12m` end today; `this-month`, `last-month` and
 * `YYYY-MM` are calendar months. A period still running ends now.
 */
function resolvePeriod(name, timeZone, now = Date.now()) {
  const key = name || DEFAULT_PERIOD;
  const today = dayKeyOf(now, timeZone);
  let from;
  let to = today;
  let label;
  if (Object.hasOwn(PERIODS, key)) {
    from = addDays(today, 1 - PERIODS[key].days);
    label = PERIODS[key].label;
  } else {
    let month = null;
    if (key === 'this-month') month = today.slice(0, 7);
    else if (key === 'last-month') month = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    else if (/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) month = key;
    if (!month) throw new ReportError(`period must be one of ${Object.keys(PERIODS).join(', ')}, this-month, last-month or YYYY-MM`);
    if (month > today.slice(0, 7)) throw new ReportError('That month has not started yet');
    from = `${month}-01`;
    const last = addDays(`${addDays(from, 31).slice(0, 7)}-01`, -1);
    to = last < today ? last : today;
    label = new Date(`${from}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return {
    key, label, from, to, timeZone, startMs: dayStart(from, timeZone), endMs: Math.min(now, dayStart(addDays(to, 1), timeZone)),
  };
}

const oneText = (value, name) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200) throw new ReportError(`${name} must be a single value`);
  return value.trim() || null;
};

/** { site, group, vendor, class } from a query, checked. */
function readFilters(query = {}) {
  const filters = {
    site: oneText(query.site, 'site'), group: oneText(query.group, 'group'), vendor: oneText(query.vendor, 'vendor'), class: oneText(query.class, 'class') || 'network',
  };
  if (filters.vendor && !Object.hasOwn(VENDORS, filters.vendor)) throw new ReportError(`vendor must be one of ${Object.keys(VENDORS).join(', ')}`);
  if (filters.group && !UUID.test(filters.group)) throw new ReportError('group must be a device group id');
  if (!CLASSES.includes(filters.class)) throw new ReportError(`class must be one of ${CLASSES.join(', ')}`);
  return filters;
}

const siteOf = (device) => device.location?.trim() || null;
const siteLabel = (site) => site || NO_SITE_LABEL;

/** The devices in the inventory now that the filters keep. */
async function currentDevices(filters, select) {
  const rows = await getPrisma().device.findMany({
    where: {
      ...classWhere(filters.class),
      ...(filters.vendor && { vendor: filters.vendor }),
      ...(filters.group && { deviceGroups: { some: { id: filters.group } } }),
    },
    select: { id: true, name: true, location: true, ...select },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  // Compared trimmed, as the site list shows them.
  return filters.site ? rows.filter((d) => (siteOf(d) || NO_SITE) === filters.site) : rows;
}

/** The same filters on DeviceDay rows: the site and vendor a device had that day; groups as they are now. */
async function dayConditions(filters) {
  const conditions = [filters.class === 'watched'
    ? Prisma.sql`"type" = ${WATCHED_TYPE}::"DeviceType"` : Prisma.sql`"type" <> ${WATCHED_TYPE}::"DeviceType"`];
  if (filters.vendor) conditions.push(Prisma.sql`"vendor" = ${filters.vendor}::"Vendor"`);
  if (filters.site === NO_SITE) conditions.push(Prisma.sql`"site" IS NULL`);
  else if (filters.site) conditions.push(Prisma.sql`"site" = ${filters.site}`);
  if (filters.group) {
    const members = await getPrisma().device.findMany({ where: { deviceGroups: { some: { id: filters.group } } }, select: { id: true } });
    conditions.push(Prisma.sql`"deviceId" = ANY(${members.map((d) => d.id)}::text[])`);
  }
  return Prisma.join(conditions, ' AND ');
}

/** A share as a percentage with two decimals, rounded down: 100 means all of it. */
function percent(part, whole) {
  if (!whole) return null;
  // The nudge keeps exact shares (0.29 of 1) from landing just under themselves.
  return Math.min(100, Math.floor((part / whole) * 10000 + 1e-7) / 100);
}

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

module.exports = {
  ReportError, NO_SITE, NO_SITE_LABEL, PERIODS, DEFAULT_PERIOD, CLASSES, TYPE_LABELS,
  resolvePeriod, readFilters, siteOf, siteLabel, currentDevices, dayConditions, percent, plural,
};
