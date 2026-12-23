/**
 * The fleet's recorded status per day, for the dashboard's trend: seconds in
 * each status added over every device that had a record that day. Unlike the
 * reports' daily figures nothing is set apart (a device offline throughout
 * counts, as do devices deleted since), so it lines up with the current counts.
 */
const { getPrisma } = require('../../config/database');
const statusRecorder = require('./status-recorder.service');
const { dayConditions } = require('./report-common');

async function read({ period, filters }) {
  await statusRecorder.flush(); // the minutes held in memory
  const days = await getPrisma().$queryRaw`
    SELECT "day"::text AS "day", bool_or("estimated") AS "estimated", count(*)::int AS "devices",
      sum("online")::float8 AS "online", sum("warning")::float8 AS "warning",
      sum("offline")::float8 AS "offline", sum("maintenance")::float8 AS "maintenance"
    FROM "DeviceDay" WHERE "day" BETWEEN ${period.from}::date AND ${period.to}::date AND ${await dayConditions(filters)}
    GROUP BY "day" ORDER BY "day"`;
  return {
    from: period.from, to: period.to, timeZone: period.timeZone, recording: statusRecorder.recordingEnabled(), days,
  };
}

module.exports = { read };
