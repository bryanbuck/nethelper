/**
 * The days before the status recorder first ran, worked out once from the
 * status changes NetHelper had logged anyway (DeviceEvent `ping.*`, `cloud.*`
 * and `check.*`, DEVICE_EVENT_RETENTION_DAYS back), so reports don't begin
 * empty after an upgrade. The status is the one the Devices page showed then
 * (the History tab's own lanes), and outages follow the recorder's rule.
 *
 * Such days are marked `estimated` and reports say so. What the log can't tell:
 *  - when NetHelper was stopped: a device keeps its last status. Hours without
 *    any ping, cloud or job history count as not measured, but only from when
 *    that history began (0.9.3).
 *  - what a device was called and where it was: name, site and the rest are
 *    today's, and devices deleted since are missing.
 *
 * Recorded days are never touched. It runs when recording starts and does
 * nothing once there are estimated days, or once the log no longer reaches
 * back before the first recorded day.
 */
const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const {
  addDays, dayKeyOf, dayStart, splitByDay, DAY_MS, HOUR_MS,
} = require('../../utils/zoned-days');
const { buildSegments, combineSegments, overlaySegments } = require('../device-history.service');
const deviceEvents = require('../device-events.service');
const reportConfig = require('./report-config.service');

const DEVICE_CHUNK = 500;
const LANES = ['ping', 'cloud', 'check'];
const STATUSES = ['online', 'warning', 'offline', 'maintenance'];

/**
 * When NetHelper is known to have run: [[from, to]] in ms. Everything before
 * its hourly history began (nothing says otherwise), then the hours that left any.
 */
function runningSpans(hours, historyBegan, from, to) {
  if (historyBegan === null || historyBegan >= to) return [[from, to]];
  const spans = historyBegan > from ? [[from, historyBegan]] : [];
  for (const hour of hours) {
    const start = Math.max(from, hour);
    const end = Math.min(to, hour + HOUR_MS);
    const last = spans[spans.length - 1];
    if (start >= end) continue; // eslint-disable-line no-continue
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else spans.push([start, end]);
  }
  return spans;
}

/** One device's status over [from, to), as the Devices page showed it. lanes: { ping, cloud, check } of { events, prior }. */
function statusSegments(device, lanes, from, to) {
  const [start, end] = [new Date(from), new Date(to)];
  const segmentsOf = (key) => {
    const { events = [], prior = null } = lanes[key] || {};
    // What the first change came from held since before it; the row that said so may be pruned.
    const previous = events[0]?.previous;
    return buildSegments(events, previous ? { type: `${key}.${previous}` } : prior, `${key}.`, start, end);
  };
  // A device now managed directly that never left a cloud: its old cloud state says nothing.
  const newestCloud = lanes.cloud?.events?.at(-1) || lanes.cloud?.prior;
  const hasCloud = newestCloud && (device.managementMode === 'cloud' || newestCloud.type === 'cloud.removed');
  const ping = segmentsOf('ping');
  const seen = hasCloud ? combineSegments(ping, segmentsOf('cloud'), start, end) : ping;
  return lanes.check ? overlaySegments(segmentsOf('check'), seen, start, end) : seen;
}

/** Segments as DeviceDay figures in seconds, by the recorder's rules. Days with nothing known are left out. */
function daysOf(segments, spans, timeZone) {
  const days = new Map();
  let lastStatus = null;
  let running = 0; // ms of the outage under way
  for (const { from, to, state } of segments) {
    if (!STATUSES.includes(state)) continue; // eslint-disable-line no-continue
    let starts = state === 'offline' && lastStatus !== 'offline';
    if (starts) running = 0;
    for (const [a, b] of spans) {
      const start = Math.max(a, from.getTime());
      const end = Math.min(b, to.getTime());
      for (const { day, ms } of start < end ? splitByDay(start, end, timeZone) : []) {
        let row = days.get(day);
        if (!row) {
          row = {
            day, online: 0, warning: 0, offline: 0, maintenance: 0, outages: 0, longestOutage: 0, runningOutage: 0, lastStatus: null,
          };
          days.set(day, row);
        }
        row[state] += ms;
        if (state === 'offline') {
          // Seen going offline; already offline when first known is no outage.
          if (starts && lastStatus) row.outages += 1;
          starts = false;
          running += ms;
          row.longestOutage = Math.max(row.longestOutage, running);
        }
        row.runningOutage = state === 'offline' ? running : 0;
        row.lastStatus = state;
      }
    }
    lastStatus = state;
  }
  const seconds = (row) => Object.fromEntries([...STATUSES, 'longestOutage', 'runningOutage'].map((k) => [k, Math.round(row[k] / 1000)]));
  return [...days.values()].map((row) => ({ ...row, ...seconds(row) }));
}

/** Each device's logged changes: Map id -> { ping: { events, prior }, ... }. */
async function readLanes(ids, from, to) {
  const prisma = getPrisma();
  // Event times are UTC without a zone.
  const [start, end] = [new Date(from).toISOString(), new Date(to).toISOString()];
  const [events, priors] = await Promise.all([
    prisma.$queryRaw`
      SELECT "deviceId", "type", "occurredAt", "data"->>'previous' AS "previous" FROM "DeviceEvent"
      WHERE "deviceId" = ANY(${ids}::text[]) AND ("type" LIKE 'ping.%' OR "type" LIKE 'cloud.%' OR "type" LIKE 'check.%')
        AND "occurredAt" >= ${start}::timestamp(3) AND "occurredAt" < ${end}::timestamp(3)
      ORDER BY "occurredAt"`,
    prisma.$queryRaw`
      SELECT DISTINCT ON ("deviceId", split_part("type", '.', 1)) "deviceId", "type" FROM "DeviceEvent"
      WHERE "deviceId" = ANY(${ids}::text[]) AND ("type" LIKE 'ping.%' OR "type" LIKE 'cloud.%' OR "type" LIKE 'check.%')
        AND "occurredAt" < ${start}::timestamp(3)
      ORDER BY "deviceId", split_part("type", '.', 1), "occurredAt" DESC`,
  ]);
  const lanesOf = new Map();
  const laneOf = (row) => {
    const key = LANES.find((k) => row.type.startsWith(`${k}.`));
    if (!lanesOf.has(row.deviceId)) lanesOf.set(row.deviceId, {});
    const lanes = lanesOf.get(row.deviceId);
    lanes[key] = lanes[key] || { events: [], prior: null };
    return lanes[key];
  };
  priors.forEach((row) => { laneOf(row).prior = row; });
  events.forEach((row) => laneOf(row).events.push(row));
  return lanesOf;
}

/** The hours NetHelper's own hourly history has anything for, and when that history began. */
async function readRunningHours(from, to) {
  const prisma = getPrisma();
  const [[{ began }], rows] = await Promise.all([
    prisma.$queryRaw`SELECT least((SELECT min("hour") FROM "DevicePingHour"), (SELECT min("hour") FROM "SystemHour")) AS "began"`,
    prisma.$queryRaw`
      SELECT "hour" FROM "DevicePingHour" WHERE "hour" >= ${new Date(from - HOUR_MS).toISOString()}::timestamp(3) AND "hour" < ${new Date(to).toISOString()}::timestamp(3)
      UNION SELECT "hour" FROM "SystemHour" WHERE "hour" >= ${new Date(from - HOUR_MS).toISOString()}::timestamp(3) AND "hour" < ${new Date(to).toISOString()}::timestamp(3)
      ORDER BY 1`,
  ]);
  return { began: began ? began.getTime() : null, hours: rows.map((r) => r.hour.getTime()) };
}

/** Fill in the days before the first recorded one. Never throws. */
async function run(now = Date.now()) {
  try {
    const prisma = getPrisma();
    const timeZone = await reportConfig.timeZone();
    if (await prisma.deviceDay.findFirst({ where: { estimated: true }, select: { day: true } })) return { days: 0 };
    const recorded = await prisma.deviceDay.findFirst({ orderBy: { day: 'asc' }, select: { day: true } });
    const firstRecorded = recorded ? recorded.day.toISOString().slice(0, 10) : dayKeyOf(now, timeZone);
    // Whole days only: the first one the log still covers from its start.
    const firstDay = addDays(dayKeyOf(now - deviceEvents.retentionDays() * DAY_MS, timeZone), 1);
    if (firstDay >= firstRecorded) return { days: 0 };
    const [from, to] = [dayStart(firstDay, timeZone), dayStart(firstRecorded, timeZone)];
    const { began, hours } = await readRunningHours(from, to);
    const spans = runningSpans(hours, began, from, to);

    const devices = await prisma.device.findMany({
      select: {
        id: true, name: true, type: true, vendor: true, model: true, location: true, managementMode: true,
      },
    });
    const rows = [];
    for (let i = 0; i < devices.length; i += DEVICE_CHUNK) {
      const chunk = devices.slice(i, i + DEVICE_CHUNK);
      const lanesOf = await readLanes(chunk.map((d) => d.id), from, to); // eslint-disable-line no-await-in-loop
      for (const device of chunk) {
        const segments = statusSegments(device, lanesOf.get(device.id) || {}, from, to);
        for (const day of daysOf(segments, spans, timeZone)) {
          rows.push({
            ...day,
            day: new Date(`${day.day}T00:00:00Z`),
            deviceId: device.id,
            name: device.name,
            type: device.type,
            vendor: device.vendor,
            model: device.model || null,
            site: device.location?.trim() || null,
            estimated: true,
          });
        }
      }
    }
    if (!rows.length) return { days: 0 };
    // One transaction: all of it or none, since a part would keep the rest from ever being filled in.
    const { count } = await prisma.deviceDay.createMany({ data: rows, skipDuplicates: true });
    logger.info(`Status history: filled in ${count} device day(s) from ${firstDay} to ${addDays(firstRecorded, -1)} from logged status changes`);
    return { days: count };
  } catch (error) {
    logger.warn(`Status history: could not fill in earlier days: ${error.message}`);
    return { days: 0 };
  }
}

module.exports = {
  run, runningSpans, statusSegments, daysOf,
};
