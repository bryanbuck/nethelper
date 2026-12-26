/**
 * What reports know about availability: how long each device showed each
 * status, per day (DeviceDay).
 *
 * Once a minute it reads the status the Devices list and dashboard show
 * (utils/device-status.js effectiveStatus: a deciding check, then ping, then
 * the cloud) and credits the minute just past to the status seen at its start.
 * Nothing is derived from ping alone, so a report cannot disagree with the
 * dashboard; no device or cloud is contacted. Time NetHelper wasn't running,
 * couldn't read its database, or had not observed the device ('unknown') is
 * credited to nothing: reports show it as not measured. Nor is time in which
 * the server itself had no network (own-network.service.js): the statuses stand
 * still then.
 *
 * An outage is counted when a device is seen going offline, on that day. One
 * already offline when it is first observed adds offline time but no outage:
 * when it began isn't known, and an upgrade would count every one at once. An
 * outage still open at midnight or at a restart goes on (lastStatus,
 * runningOutage), so it is counted once.
 *
 * Today's row of every device is held in memory and written whole every
 * FLUSH_MS, before a report is built, and at shutdown: a write can be repeated
 * safely, and a crash loses at most one interval. In memory, single instance,
 * like the ping monitor.
 */
const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const { effectiveStatus, UNKNOWN } = require('../../utils/device-status');
const { dayKeyOf, splitByDay, DAY_MS } = require('../../utils/zoned-days');
const reportConfig = require('./report-config.service');
const statusBackfill = require('./status-backfill');
const ownNetwork = require('../own-network.service');

const TICK_MS = 60 * 1000;
const FLUSH_MS = 10 * 60 * 1000;
// A longer pause between two reads (a suspended host, a stuck database) is not
// known time: nothing is credited for it.
const MAX_GAP_MS = 3 * TICK_MS;
const WRITE_CHUNK = 1000;
const PRUNE_BATCH = 10000;
const PRUNE_MAX_BATCHES = 500;
const DEFAULT_RETENTION_DAYS = 400;
const STATUSES = ['online', 'warning', 'offline', 'maintenance'];

/** STATUS_HISTORY_ENABLED=false records nothing; what is stored stays readable until it ages out. */
const recordingEnabled = () => process.env.STATUS_HISTORY_ENABLED !== 'false';

const retentionDays = () => {
  const n = Number(process.env.STATUS_HISTORY_RETENTION_DAYS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RETENTION_DAYS;
};

const DEVICE_SELECT = {
  id: true, name: true, type: true, vendor: true, model: true, location: true,
  managementMode: true, pingStatus: true, cloudStatus: true, checkStatus: true, ipAddress: true,
};

/** A day's row in memory: times in ms (the table holds whole seconds). */
const emptyDay = (deviceId, day, previous = null) => {
  const open = previous?.lastStatus === 'offline';
  return {
    deviceId, day, online: 0, warning: 0, offline: 0, maintenance: 0, outages: 0, longestOutage: 0,
    runningOutage: open ? previous.runningOutage : 0,
    lastStatus: previous?.lastStatus ?? null,
  };
};

const fromStored = (r) => ({
  ...r,
  day: new Date(r.day).toISOString().slice(0, 10),
  ...Object.fromEntries([...STATUSES, 'longestOutage', 'runningOutage'].map((k) => [k, r[k] * 1000])),
});

const describe = (row, device) => Object.assign(row, {
  name: device.name,
  type: device.type,
  vendor: device.vendor,
  model: device.model || null,
  site: device.location?.trim() || null,
});

class StatusRecorderService {
  constructor() {
    this.reset();
  }

  reset() {
    clearInterval(this.timer);
    this.timer = null;
    this.devices = new Map(); // id -> { row, status (at the last read), dirty }
    this.finished = []; // rows of past days and deleted devices, not written yet
    this.merged = new Set(); // ids merged away: never recorded again
    this.lastTick = null;
    this.ticking = null;
    this.flushing = null;
    this.lastFlushAt = 0;
    this.failing = false;
  }

  start() {
    clearInterval(this.timer);
    if (!recordingEnabled()) {
      logger.info('Status history disabled via STATUS_HISTORY_ENABLED');
      return;
    }
    this.timer = setInterval(() => this.run(), TICK_MS);
    this.timer.unref?.();
    // Once there is a first recorded day, the days before it can be estimated.
    this.run().then(() => statusBackfill.run());
  }

  /** One read, and a write when one is due. Never throws. */
  async run(now = Date.now()) {
    try {
      await this.tick(now);
      if (this.failing) logger.info('Status history: recording again');
      this.failing = false;
    } catch (error) {
      // Once per outage, not once a minute.
      if (!this.failing) logger.warn(`Status history: could not read device statuses: ${error.message}`);
      this.failing = true;
      return;
    }
    if (now - this.lastFlushAt >= FLUSH_MS) await this.flush(now);
  }

  tick(now = Date.now()) {
    if (!this.ticking) {
      this.ticking = this.read(now).finally(() => { this.ticking = null; });
    }
    return this.ticking;
  }

  async read(now) {
    const prisma = getPrisma();
    const timeZone = await reportConfig.timeZone();
    const devices = (await prisma.device.findMany({ select: DEVICE_SELECT })).filter((d) => !this.merged.has(d.id));
    const blind = await ownNetwork.check(devices.map((d) => d.ipAddress));
    const fresh = devices.filter((d) => !this.devices.has(d.id)).map((d) => d.id);
    const stored = fresh.length ? await prisma.$queryRaw`
      SELECT DISTINCT ON ("deviceId") * FROM "DeviceDay"
      WHERE "deviceId" = ANY(${fresh}::text[]) ORDER BY "deviceId", "day" DESC` : [];
    const storedOf = new Map(stored.map((r) => [r.deviceId, fromStored(r)]));

    // Everything below is synchronous: a merge or a flush never sees half a read.
    const gap = this.lastTick === null ? 0 : now - this.lastTick;
    const parts = gap > 0 && gap <= MAX_GAP_MS ? splitByDay(this.lastTick, now, timeZone) : [];
    const today = dayKeyOf(now, timeZone);
    const seen = new Set();
    for (const device of devices) {
      if (this.merged.has(device.id)) continue; // merged while the read ran
      seen.add(device.id);
      let entry = this.devices.get(device.id);
      if (!entry) {
        entry = { row: storedOf.get(device.id) || null, status: null, dirty: false };
        this.devices.set(device.id, entry);
      }
      if (entry.status && entry.status !== UNKNOWN) {
        for (const { day, ms } of parts) this.credit(this.rowFor(entry, device, day), entry, ms);
      }
      const row = this.rowFor(entry, device, today);
      const status = blind ? UNKNOWN : effectiveStatus(device);
      if (status !== UNKNOWN) {
        if (status === 'offline' && row.lastStatus !== 'offline') {
          if (row.lastStatus) row.outages += 1;
          row.runningOutage = 0;
          entry.dirty = true;
        }
        if (row.lastStatus !== status) entry.dirty = true;
        row.lastStatus = status;
      }
      describe(row, device);
      entry.status = status;
    }
    for (const [id, entry] of this.devices) {
      if (seen.has(id)) continue;
      if (entry.dirty && entry.row) this.finished.push(entry.row); // deleted: keep what it had
      this.devices.delete(id);
    }
    this.lastTick = now;
  }

  // eslint-disable-next-line class-methods-use-this
  credit(row, entry, ms) {
    row[entry.status] += ms;
    if (entry.status === 'offline') {
      row.runningOutage += ms;
      row.longestOutage = Math.max(row.longestOutage, row.runningOutage);
    }
    entry.dirty = true;
  }

  /**
   * The entry's row for a day. A day earlier than the row's (the report time
   * zone was moved west) goes on filling the row there is: opening the earlier
   * day again would overwrite what it already holds.
   */
  rowFor(entry, device, day) {
    if (entry.row && day <= entry.row.day) return entry.row;
    if (entry.row && entry.dirty) this.finished.push(entry.row);
    entry.row = describe(emptyDay(device.id, day, entry.row), device);
    entry.dirty = true;
    return entry.row;
  }

  /** Write every changed row. Never throws; a failed write is kept for the next one. */
  flush(now = Date.now()) {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      this.lastFlushAt = now;
      const past = this.finished;
      this.finished = [];
      const entries = [...this.devices.values()].filter((e) => e.dirty && e.row);
      const jobs = [
        ...past.map((row) => ({ row, retry: () => this.finished.push(row) })),
        ...entries.map((e) => {
          const row = { ...e.row };
          // Midnight may have passed while the write ran: then the row is a past day's.
          const retry = () => {
            if (e.row.day === row.day) e.dirty = true;
            // Unless its fuller version already waits: one row per day in a write.
            else if (!this.finished.some((f) => f.deviceId === row.deviceId && f.day === row.day)) this.finished.push(row);
          };
          return { row, retry };
        }),
      ];
      entries.forEach((e) => { e.dirty = false; });
      let written = 0;
      for (let i = 0; i < jobs.length; i += WRITE_CHUNK) {
        const chunk = jobs.slice(i, i + WRITE_CHUNK);
        try {
          written += await this.write(chunk.map((j) => j.row));
        } catch (error) {
          logger.warn(`Status history: could not write ${chunk.length} row(s): ${error.message}`);
          chunk.forEach((j) => j.retry());
        }
      }
      return { written };
    })().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  // eslint-disable-next-line class-methods-use-this
  async write(rows) {
    const col = (fn) => rows.map(fn);
    const sec = (key) => rows.map((r) => Math.round(r[key] / 1000));
    return getPrisma().$executeRaw`
      INSERT INTO "DeviceDay" ("deviceId", "day", "name", "type", "vendor", "model", "site", "online", "warning", "offline",
                               "maintenance", "outages", "longestOutage", "runningOutage", "lastStatus")
      SELECT u."deviceId", u."day"::date, u."name", u."type"::"DeviceType", u."vendor"::"Vendor", u."model", u."site", u."online", u."warning",
             u."offline", u."maintenance", u."outages", u."longestOutage", u."runningOutage", u."lastStatus"::"DeviceStatus"
      FROM unnest(
        ${col((r) => r.deviceId)}::text[], ${col((r) => r.day)}::text[], ${col((r) => r.name)}::text[], ${col((r) => r.type)}::text[],
        ${col((r) => r.vendor)}::text[], ${col((r) => r.model)}::text[], ${col((r) => r.site)}::text[],
        ${sec('online')}::int[], ${sec('warning')}::int[], ${sec('offline')}::int[], ${sec('maintenance')}::int[],
        ${col((r) => r.outages)}::int[], ${sec('longestOutage')}::int[], ${sec('runningOutage')}::int[], ${col((r) => r.lastStatus)}::text[]
      ) AS u("deviceId", "day", "name", "type", "vendor", "model", "site", "online", "warning", "offline",
             "maintenance", "outages", "longestOutage", "runningOutage", "lastStatus")
      ON CONFLICT ("deviceId", "day") DO UPDATE SET
        "name" = EXCLUDED."name", "type" = EXCLUDED."type", "vendor" = EXCLUDED."vendor", "model" = EXCLUDED."model", "site" = EXCLUDED."site",
        "online" = EXCLUDED."online", "warning" = EXCLUDED."warning", "offline" = EXCLUDED."offline", "maintenance" = EXCLUDED."maintenance",
        "outages" = EXCLUDED."outages", "longestOutage" = EXCLUDED."longestOutage", "runningOutage" = EXCLUDED."runningOutage",
        "lastStatus" = EXCLUDED."lastStatus"`;
  }

  /**
   * Fold merged devices' days into the kept one's, inside the merge
   * transaction. Two rows for one day watched the same hardware, so they are
   * not added (a day would pass 24 hours): the better-measured one stays.
   */
  // eslint-disable-next-line class-methods-use-this
  async mergeDays(tx, sourceIds, targetId) {
    await tx.$executeRaw`
      INSERT INTO "DeviceDay" AS kept ("deviceId", "day", "name", "type", "vendor", "model", "site", "online", "warning", "offline",
                                       "maintenance", "outages", "longestOutage", "runningOutage", "lastStatus", "estimated")
      SELECT DISTINCT ON ("day") ${targetId}, "day", "name", "type", "vendor", "model", "site", "online", "warning", "offline",
             "maintenance", "outages", "longestOutage", "runningOutage", "lastStatus", "estimated"
      FROM "DeviceDay" WHERE "deviceId" = ANY(${sourceIds}::text[])
      ORDER BY "day", "online" + "warning" + "offline" + "maintenance" DESC
      ON CONFLICT ("deviceId", "day") DO UPDATE SET
        "name" = EXCLUDED."name", "type" = EXCLUDED."type", "vendor" = EXCLUDED."vendor", "model" = EXCLUDED."model", "site" = EXCLUDED."site",
        "online" = EXCLUDED."online", "warning" = EXCLUDED."warning", "offline" = EXCLUDED."offline", "maintenance" = EXCLUDED."maintenance",
        "outages" = EXCLUDED."outages", "longestOutage" = EXCLUDED."longestOutage", "runningOutage" = EXCLUDED."runningOutage",
        "lastStatus" = EXCLUDED."lastStatus", "estimated" = EXCLUDED."estimated"
      WHERE EXCLUDED."online" + EXCLUDED."warning" + EXCLUDED."offline" + EXCLUDED."maintenance"
          > kept."online" + kept."warning" + kept."offline" + kept."maintenance"`;
    await tx.deviceDay.deleteMany({ where: { deviceId: { in: sourceIds } } });
  }

  /** After a merge: the sources are gone, and the kept device's row is read again. */
  forgetMerged(sourceIds, targetId) {
    for (const id of sourceIds) {
      this.merged.add(id);
      this.devices.delete(id);
    }
    this.finished = this.finished.filter((r) => !sourceIds.includes(r.deviceId));
    this.devices.delete(targetId);
  }

  /** Delete rows past STATUS_HISTORY_RETENTION_DAYS, in batches (housekeeping). */
  // eslint-disable-next-line class-methods-use-this
  async prune(now = new Date()) {
    const cutoff = new Date(now.getTime() - retentionDays() * DAY_MS).toISOString().slice(0, 10);
    let total = 0;
    for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
      const count = await getPrisma().$executeRaw`
        DELETE FROM "DeviceDay" WHERE ctid IN (
          SELECT ctid FROM "DeviceDay" WHERE "day" < ${cutoff}::date LIMIT ${PRUNE_BATCH}
        )`;
      total += count;
      if (count < PRUNE_BATCH) break;
    }
    return { statusDays: total };
  }

  /** Shutdown: credit the time since the last read, then write. */
  async stop() {
    if (!recordingEnabled()) return;
    clearInterval(this.timer);
    this.timer = null;
    if (this.ticking) await this.ticking.catch(() => {});
    await this.tick().catch(() => {});
    if (this.flushing) await this.flushing;
    await this.flush();
  }
}

const service = new StatusRecorderService();
module.exports = service;
module.exports.StatusRecorderService = StatusRecorderService;
module.exports.retentionDays = retentionDays;
module.exports.recordingEnabled = recordingEnabled;
module.exports.TICK_MS = TICK_MS;
module.exports.MAX_GAP_MS = MAX_GAP_MS;
