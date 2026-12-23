/**
 * Availability from the recorded daily statuses (status-recorder.service.js).
 *
 * One definition everywhere: online / (online + offline). Warning time (the
 * cloud and ping disagree, or pings are being missed) is neither, and is shown
 * beside it; so is time not measured. The parts always add up to the period.
 *
 * A device offline throughout the period (offlineThroughout) is listed apart and
 * left out of every other figure: spares and retired gear would otherwise hide
 * how the devices in use did. How many were left out is always said.
 */
const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../../config/database');
const { addDays, dayStart } = require('../../utils/zoned-days');
const statusRecorder = require('./status-recorder.service');
const {
  TYPE_LABELS, siteLabel, dayConditions, percent, plural,
} = require('./report-common');

const OUTAGES = 'An outage is counted when NetHelper sees a device go offline. A device that was already offline when recording began adds offline time but no outage.';
const DEFINITION = 'Availability is time online divided by time online plus time offline, using the status the Devices page shows. '
  + 'Warning (for example, the cloud reports a device online but NetHelper cannot reach it) and time not measured count for neither, and are shown separately.';

// Shorter, and an outage early in a month would leave the figures while it is news.
const THROUGHOUT_MIN_DAYS = 3;
const THROUGHOUT = `A device is offline throughout when it was not online at all in the period and was offline for at least ${THROUGHOUT_MIN_DAYS} days of it.`;

const emptySums = () => ({
  online: 0, warning: 0, offline: 0, maintenance: 0, outages: 0, longestOutage: 0,
});

function add(a, b) {
  for (const key of ['online', 'warning', 'offline', 'maintenance', 'outages']) a[key] += b[key];
  a.longestOutage = Math.max(a.longestOutage, b.longestOutage);
  return a;
}

/** Never online, and not just out of ping's reach: that is time in warning. */
const offlineThroughout = (s) => s.online === 0 && s.offline >= THROUGHOUT_MIN_DAYS * 86400 && s.offline > s.warning;

const measured = (s) => s.online + s.warning + s.offline + s.maintenance;

/** Sums as a report row's figures; `span` = the seconds they should add up to. */
function figures(sums, span) {
  const notMeasured = Math.max(0, Math.round(span) - measured(sums));
  return {
    availability: percent(sums.online, sums.online + sums.offline),
    shares: {
      online: sums.online, warning: sums.warning, offline: sums.offline, maintenance: sums.maintenance, notMeasured,
    },
    warning: sums.warning,
    offline: sums.offline,
    notMeasured,
    outages: sums.outages,
    // Recorded from the outage's start, which may be before this period.
    longestOutage: Math.min(sums.longestOutage, sums.offline),
  };
}

const SUMS = Prisma.sql`
  sum("online")::float8 AS "online", sum("warning")::float8 AS "warning", sum("offline")::float8 AS "offline",
  sum("maintenance")::float8 AS "maintenance", sum("outages")::int AS "outages", max("longestOutage")::int AS "longestOutage"`;

/** Group rows by a key, adding sums and spans. Lowest availability first, unmeasured last. */
function grouped(devices, keyOf, labelOf) {
  const groups = new Map();
  for (const part of devices) {
    const key = keyOf(part);
    let g = groups.get(key);
    if (!g) {
      g = { key, label: labelOf(key), ids: new Set(), sums: emptySums(), span: 0 };
      groups.set(key, g);
    }
    g.ids.add(part.deviceId);
    add(g.sums, part.sums);
    g.span += part.span;
  }
  return [...groups.values()].map((g) => ({ label: g.label, devices: g.ids.size, ...figures(g.sums, g.span) })).sort(byAvailability);
}

const byAvailability = (a, b) => (a.availability ?? 101) - (b.availability ?? 101)
  || b.offline - a.offline || String(a.label ?? a.device?.name).localeCompare(String(b.label ?? b.device?.name), undefined, { numeric: true });

/**
 * The period's figures: fleet, per site, type, device and day.
 * recordedFrom: the first day there is any record of; the period starts no
 * earlier, so time before NetHelper recorded isn't held against anything.
 */
async function read({ period, filters }) {
  const prisma = getPrisma();
  await statusRecorder.flush(); // the minutes held in memory
  const [{ first }] = await prisma.$queryRaw`SELECT min("day")::text AS "first" FROM "DeviceDay"`;
  const from = first && first > period.from ? first : period.from;
  if (!first || from > period.to) {
    return {
      recordedFrom: first, from: null, total: figures(emptySums(), 0), deviceCount: 0, sites: [], types: [], devices: [], away: [], days: [],
    };
  }
  const where = Prisma.sql`"day" BETWEEN ${from}::date AND ${period.to}::date AND ${await dayConditions(filters)}`;
  const [parts, existing] = await Promise.all([
    // A device that moved has a row per site, the latest last. Postgres expects far
    // more groups than there are and would sort a year on disk; with this much memory
    // for the one query it adds up in place. max() of day + name gives the newest name.
    prisma.$transaction([
      prisma.$executeRaw`SET LOCAL work_mem = '32MB'`,
      prisma.$queryRaw`
        SELECT "deviceId", "site", "type"::text AS "type", substr(max(("day"::text || "name") COLLATE "C"), 11) AS "name", max("day")::text AS "lastDay", ${SUMS}
        FROM "DeviceDay" WHERE ${where} GROUP BY "deviceId", "site", "type" ORDER BY max("day")`,
    ]).then(([, rows]) => rows),
    prisma.device.findMany({ select: { id: true, lastSeen: true } }),
  ]);

  const span = (period.endMs - dayStart(from, period.timeZone)) / 1000;
  const known = new Map(existing.map((d) => [d.id, d]));
  const byDevice = new Map();
  for (const p of parts) {
    const sums = add(emptySums(), p);
    const d = byDevice.get(p.deviceId) || { deviceId: p.deviceId, parts: [], sums: emptySums() };
    d.parts.push({ deviceId: p.deviceId, site: p.site, type: p.type, name: p.name, sums, span: measured(sums) });
    add(d.sums, sums);
    byDevice.set(p.deviceId, d);
  }
  for (const d of byDevice.values()) {
    // What is left of the period goes to the site it is at last, so sites add up to the fleet.
    d.latest = d.parts[d.parts.length - 1];
    d.latest.span += Math.max(0, span - measured(d.sums));
  }

  const away = [...byDevice.values()].filter((d) => offlineThroughout(d.sums));
  const awayIds = away.map((d) => d.deviceId);
  awayIds.forEach((id) => byDevice.delete(id));
  // Two rows a day when some are away: theirs only says whether the day is estimated.
  const dayRows = await prisma.$queryRaw`
    SELECT "day"::text AS "day", "deviceId" = ANY(${awayIds}::text[]) AS "away", bool_or("estimated") AS "estimated", ${SUMS}
    FROM "DeviceDay" WHERE ${where} GROUP BY 1, 2 ORDER BY 1`;
  const days = new Map();
  for (const r of dayRows) {
    const d = days.get(r.day) || { day: r.day, estimated: false, sums: emptySums() };
    d.estimated = d.estimated || r.estimated;
    if (!r.away) add(d.sums, r);
    days.set(r.day, d);
  }

  const row = (d) => ({
    device: { id: known.has(d.deviceId) ? d.deviceId : null, name: d.latest.name },
    site: siteLabel(d.latest.site),
    type: TYPE_LABELS[d.latest.type] || d.latest.type,
    ...figures(d.sums, span),
  });
  const all = [...byDevice.values()].flatMap((d) => d.parts);
  const total = emptySums();
  all.forEach((p) => add(total, p.sums));
  return {
    recordedFrom: first,
    from,
    deviceCount: byDevice.size,
    total: figures(total, span * byDevice.size),
    sites: grouped(all, (p) => p.site, siteLabel),
    types: grouped(all, (p) => p.type, (t) => TYPE_LABELS[t] || t),
    devices: [...byDevice.values()].map(row).sort(byAvailability),
    away: away.map((d) => ({ ...row(d), lastSeen: known.get(d.deviceId)?.lastSeen?.toISOString() ?? null }))
      .sort((a, b) => (a.lastSeen || '').localeCompare(b.lastSeen || '') || byAvailability(a, b)),
    days: [...days.values()].map((d) => {
      const length = (Math.min(period.endMs, dayStart(addDays(d.day, 1), period.timeZone)) - dayStart(d.day, period.timeZone)) / 1000;
      return { day: d.day, estimated: d.estimated, ...figures(d.sums, length * byDevice.size) };
    }),
  };
}

/** Lines saying what the figures do and don't cover. */
function coverageNotes(data, period) {
  const off = statusRecorder.recordingEnabled() ? [] : ['Recording is turned off on the server (STATUS_HISTORY_ENABLED=false), so time since then is not measured.'];
  if (!data.from) {
    if (off.length && !data.recordedFrom) return ['No availability is recorded: recording is turned off on the server (STATUS_HISTORY_ENABLED=false).'];
    return [...off, data.recordedFrom
      ? `Availability has been recorded since ${data.recordedFrom}; there is none for this period.`
      : 'No availability has been recorded yet. Recording starts when this version of NetHelper first runs, and a first figure appears within minutes.'];
  }
  const notes = [DEFINITION, OUTAGES, ...off];
  const estimated = data.days.filter((d) => d.estimated);
  if (estimated.length) {
    notes.push(`${estimated[0].day} to ${estimated[estimated.length - 1].day} are estimated from the status changes NetHelper had logged before it recorded this history. `
      + 'Time NetHelper was stopped then may count as the status before it, and devices deleted since are missing.');
  }
  if (data.from > period.from) notes.push(`There is no availability before ${data.from}, so this report starts there and not on ${period.from}.`);
  if (data.away.length) {
    notes.push(`${plural(data.away.length, 'device')} offline throughout ${data.away.length === 1 ? 'is' : 'are'} listed apart and left out of the availability, outage, site, type and daily figures. ${THROUGHOUT}`);
  }
  const removed = [...data.devices, ...data.away].filter((d) => !d.device.id).length;
  if (removed) notes.push(`Includes ${plural(removed, 'device')} no longer in the inventory.`);
  return notes;
}

const FIGURE_COLUMNS = [
  { key: 'availability', label: 'Availability', kind: 'percent' },
  { key: 'shares', label: 'Time', kind: 'shares' },
  { key: 'offline', label: 'Offline', kind: 'duration' },
  { key: 'warning', label: 'Warning', kind: 'duration' },
  { key: 'notMeasured', label: 'Not measured', kind: 'duration' },
  { key: 'outages', label: 'Outages', kind: 'number' },
  { key: 'longestOutage', label: 'Longest offline', kind: 'duration' },
];

const toneOf = (availability) => {
  if (availability === null) return null;
  if (availability >= 99) return 'success';
  return availability >= 95 ? 'warning' : 'error';
};

/** The devices offline throughout, as a table; limit: only the first ones. */
function awayTable(data, limit = Infinity) {
  const shown = data.away.slice(0, limit);
  return {
    key: 'away',
    title: 'Offline throughout',
    note: `${shown.length < data.away.length ? `${shown.length} of ${data.away.length}, longest unseen first; the Availability report lists all. ` : ''}`
      + 'Left out of the other availability figures. Last seen is as of when the report was made.',
    empty: 'No device was offline throughout this period.',
    columns: [
      { key: 'device', label: 'Device', kind: 'device' }, { key: 'site', label: 'Site', kind: 'text' }, { key: 'type', label: 'Type', kind: 'text' },
      { key: 'lastSeen', label: 'Last seen', kind: 'date' }, { key: 'offline', label: 'Offline', kind: 'duration' },
    ],
    rows: shown,
  };
}

function countedDetail({ deviceCount, away }) {
  if (deviceCount) return `${plural(deviceCount, 'device')}${away.length ? `, without ${away.length} offline throughout` : ', all measured time together'}`;
  return away.length ? 'Every device was offline throughout' : 'Nothing recorded yet';
}

/** The headline figures the summary shows too. */
function headline(data) {
  const { total } = data;
  return [
    {
      key: 'availability', label: 'Availability', value: total.availability, kind: 'percent', tone: toneOf(total.availability),
      detail: countedDetail(data),
    },
    {
      key: 'outages', label: 'Outages', value: data.from ? total.outages : null, kind: 'number',
      detail: `${plural(data.devices.filter((d) => d.outages > 0).length, 'device')} affected`,
    },
    {
      key: 'away', label: 'Offline throughout', value: data.from ? data.away.length : null, kind: 'number', tone: data.away.length ? 'warning' : null,
      detail: 'Devices not online at all, listed apart',
    },
  ];
}

async function build({ period, filters }) {
  const data = await read({ period, filters });
  const { total } = data;
  const whole = Object.values(total.shares).reduce((a, b) => a + b, 0);
  return {
    notes: coverageNotes(data, period),
    headline: [
      ...headline(data),
      { key: 'offline', label: 'Time offline', value: data.from ? total.offline : null, kind: 'duration', detail: 'Added over the devices counted' },
      { key: 'notMeasured', label: 'Not measured', value: percent(total.notMeasured, whole), kind: 'percent', detail: 'Share of the period with no status on record' },
    ],
    series: [{ key: 'days', title: 'Time not online', points: data.days.map((d) => ({ day: d.day, estimated: d.estimated, availability: d.availability, shares: d.shares })) }],
    tables: [
      { key: 'sites', title: 'By site', columns: [{ key: 'label', label: 'Site', kind: 'text' }, { key: 'devices', label: 'Devices', kind: 'number' }, ...FIGURE_COLUMNS], rows: data.sites },
      { key: 'types', title: 'By type', columns: [{ key: 'label', label: 'Type', kind: 'text' }, { key: 'devices', label: 'Devices', kind: 'number' }, ...FIGURE_COLUMNS], rows: data.types },
      {
        key: 'devices', title: 'By device, lowest first', note: 'Open a device\'s History tab for the times of its recent outages.',
        columns: [{ key: 'device', label: 'Device', kind: 'device' }, { key: 'site', label: 'Site', kind: 'text' }, { key: 'type', label: 'Type', kind: 'text' }, ...FIGURE_COLUMNS],
        rows: data.devices,
      },
      awayTable(data),
    ],
  };
}

/** One device's calendar months, newest first, for its page. */
async function deviceMonths(deviceId, timeZone, now = Date.now()) {
  await statusRecorder.flush();
  const rows = await getPrisma().$queryRaw`
    SELECT to_char("day", 'YYYY-MM') AS "month", min("day")::text AS "first", bool_or("estimated") AS "estimated", ${SUMS}
    FROM "DeviceDay" WHERE "deviceId" = ${deviceId} GROUP BY 1 ORDER BY 1 DESC`;
  return rows.map((r) => {
    const next = `${addDays(`${r.month}-01`, 31).slice(0, 7)}-01`;
    const span = Math.max(0, Math.min(now, dayStart(next, timeZone)) - dayStart(r.first, timeZone)) / 1000;
    return { month: r.month, from: r.first, estimated: r.estimated, ...figures(add(emptySums(), r), span) };
  });
}

module.exports = {
  id: 'availability',
  title: 'Availability',
  description: 'How much of the time devices were online, by site, type and device, with outages.',
  build, read, coverageNotes, headline, figures, deviceMonths, offlineThroughout, awayTable, FIGURE_COLUMNS, DEFINITION,
};
