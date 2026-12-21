/**
 * NetHelper watching itself. Once a minute, on a timer in this process (not
 * a Bull job: one of the things it must notice is that the jobs stopped),
 * whether or not anyone has System Status open, it reads a few figures the
 * app already keeps and reports six conditions as alerts:
 *
 *   job.overrun            a recurring job keeps outlasting its interval
 *   job.stalled            a recurring job has stopped finishing runs
 *   system.disk-low        a volume NetHelper writes to is nearly full
 *   system.event-loop      the backend is too busy to answer promptly
 *   system.db-connections  the database is close to its connection limit
 *   live.capacity          devices with Always monitor on are not monitored
 *
 * The ping monitor's pattern (ping-monitor.service.js reportConditions): a
 * fixed subject, `{ bump: false }` because every pass reports the state, and
 * raise and clear thresholds apart so a figure near the line doesn't flap.
 * Each source is read on its own with a timeout: one that fails is logged
 * and leaves its alerts as they are. In memory, single instance.
 */
const logger = require('../utils/logger');
const { withTimeout } = require('../utils/with-timeout');
const alertService = require('./alert.service');
const { median, OVERRUN_STREAK } = require('./ping-sweep-stats');

const CHECK_INTERVAL_MS = 60 * 1000;
const SOURCE_TIMEOUT_MS = 5000;
const GIB = 1024 ** 3;

// Disk: raise under 10% free, or under 1 GiB on a volume big enough for that
// to mean "nearly full"; clear only well above both.
const DISK = { raisePct: 0.10, clearPct: 0.15, raiseBytes: GIB, clearBytes: 2 * GIB, bytesFromTotal: 10 * GIB };
// Event loop: the median of the samples' p99 delay over the window. A median
// over minutes ignores one slow tick and catches a backend that stays busy.
const LOOP = { windowMs: 5 * 60 * 1000, raiseMs: 250, clearMs: 100, coverage: 0.6 };
const DB = { raise: 0.85, clear: 0.70 };

const duration = (ms) => {
  if (ms < 90 * 1000) return `${Math.round(ms / 1000)} s`;
  if (ms < 90 * 60 * 1000) return `${Math.round(ms / 60000)} min`;
  return `${(ms / 3600000).toFixed(1)} h`;
};
const gib = (bytes) => `${(bytes / GIB).toFixed(bytes < 10 * GIB ? 1 : 0)} GB`;

/** 'raise' | 'clear' | null (between the thresholds: leave it) for one volume. */
function diskVerdict({ total, free }) {
  if (!(total > 0) || !Number.isFinite(free)) return null;
  const pct = free / total;
  const sized = total >= DISK.bytesFromTotal;
  if (pct < DISK.raisePct || (sized && free < DISK.raiseBytes)) return 'raise';
  if (pct >= DISK.clearPct && (!sized || free >= DISK.clearBytes)) return 'clear';
  return null;
}

/**
 * Locations grouped by filesystem: three folders on one volume are one
 * condition, not three alerts. Locations that could not be read are left out.
 */
function groupVolumes(volumes) {
  const groups = new Map();
  for (const volume of volumes) {
    if (volume.error || !(volume.total > 0)) continue;
    const key = volume.dev != null ? String(volume.dev) : volume.path;
    const group = groups.get(key) || { key, labels: [], paths: [], total: volume.total, free: volume.free };
    group.labels.push(volume.label);
    group.paths.push(volume.path);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The event-loop verdict from System Status's fast samples (`{ at, loopP99, intervalMs }`). */
function loopVerdict(samples, { now = Date.now(), sampleIntervalMs } = {}) {
  const recent = samples.filter((s) => Date.parse(s.at) >= now - LOOP.windowMs && Number.isFinite(s.loopP99));
  const expected = LOOP.windowMs / (sampleIntervalMs || 5000);
  if (recent.length < expected * LOOP.coverage) return { verdict: null, median: null, samples: recent.length };
  const value = median(recent.map((s) => s.loopP99));
  let verdict = null;
  if (value >= LOOP.raiseMs) verdict = 'raise';
  else if (value < LOOP.clearMs) verdict = 'clear';
  return { verdict, median: value, samples: recent.length };
}

function dbVerdict({ connections, maxConnections }) {
  if (!(maxConnections > 0) || !Number.isFinite(connections)) return { verdict: null, share: null };
  const share = connections / maxConnections;
  let verdict = null;
  if (share >= DB.raise) verdict = 'raise';
  else if (share < DB.clear) verdict = 'clear';
  return { verdict, share };
}

/** Devices with Always monitor on that the live monitor holds no session for, because it is full. */
function liveVerdict({ enabled, monitors, always, limit }, wanted) {
  if (!enabled) return { verdict: 'clear', missing: 0 };
  const missing = Math.max(0, wanted - always);
  return { verdict: missing > 0 && monitors >= limit ? 'raise' : 'clear', missing };
}

class HealthWatchService {
  constructor() {
    this.timer = null;
    this.checking = false;
    this.lastCheckAt = null;
    // path -> the subject its volume last reported under, for a pass that can't read it.
    this.volumeSubjects = new Map();
  }

  start() {
    if (this.timer || process.env.HEALTH_WATCH_ENABLED === 'false') return;
    this.timer = setInterval(() => this.check().catch(() => {}), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass over every source. A source that throws or hangs skips only itself. */
  async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const sources = {
        jobs: () => this.checkJobs(),
        disk: () => this.checkDisk(),
        'event loop': () => this.checkEventLoop(),
        database: () => this.checkDatabase(),
        'live monitor': () => this.checkLiveMonitor(),
      };
      await Promise.all(Object.entries(sources).map(async ([label, fn]) => {
        try {
          await withTimeout(Promise.resolve().then(fn), SOURCE_TIMEOUT_MS, `health watch: ${label}`);
        } catch (error) {
          logger.warn(`health-watch: ${label} check failed: ${error.message}`);
        }
      }));
      this.lastCheckAt = new Date().toISOString();
    } finally {
      this.checking = false;
    }
  }

  async checkJobs() {
    const conditions = require('./run-stats').conditions();
    // Subjects whose alert stays as it is: raised now, or over the interval
    // but not three runs in a row. Everything else of the rule is cleared,
    // which also covers a job that no longer exists.
    const keepOverrun = [];
    const keepStalled = [];
    for (const job of conditions) {
      const subject = { subjectKey: job.name };
      if (job.overrunAlert && job.overrun !== 'clear') {
        keepOverrun.push(job.name);
        if (job.overrun === 'raise') {
          const factor = (job.last.durationMs / job.intervalMs).toFixed(1);
          await alertService.raise('job.overrun', {
            ...subject,
            title: `${job.label} is running long`,
            message: `The last ${OVERRUN_STREAK} runs each took longer than the ${duration(job.intervalMs)} between runs (the latest ${duration(job.last.durationMs)}, ${factor}x). Runs that would overlap are skipped, so what it collects is older than its schedule says. See Scheduled work on System Status.`,
            data: { job: job.name, durationMs: job.last.durationMs, intervalMs: job.intervalMs, items: job.last.items },
          }, { bump: false });
        }
      }
      if (job.stallAlert && job.stalled) {
        keepStalled.push(job.name);
        const since = job.lastFinishedAt ? `since ${job.lastFinishedAt}` : 'since NetHelper started';
        const cadence = job.cron
          ? `its schedule (${job.cron.expression}, ${job.cron.timezone}) has come round ${require('./run-stats').STALLED_INTERVALS} times`
          : `it should run every ${duration(job.intervalMs)}`;
        await alertService.raise('job.stalled', {
          ...subject,
          title: `${job.label} has stopped running`,
          message: job.runningSince
            ? `A run that started at ${job.runningSince} has not finished, and none has finished ${since} (${cadence}). Restarting the backend ends a stuck run.`
            : `No run has finished ${since}; ${cadence}. Check that Redis is reachable and the queue is not paused (System Status), then restart the backend.`,
          data: { job: job.name, intervalMs: job.intervalMs, cron: job.cron, lastFinishedAt: job.lastFinishedAt, runningSince: job.runningSince },
        }, { bump: false });
      }
    }
    await alertService.clearExcept('job.overrun', keepOverrun);
    await alertService.clearExcept('job.stalled', keepStalled);
  }

  async checkDisk() {
    const volumes = await require('./system-status.service').storageVolumes();
    const keep = [];
    for (const group of groupVolumes(volumes)) {
      const verdict = diskVerdict(group);
      if (verdict === 'clear') {
        for (const path of group.paths) this.volumeSubjects.delete(path);
        continue;
      }
      const subjectKey = `volume:${group.key}`;
      for (const path of group.paths) this.volumeSubjects.set(path, subjectKey);
      keep.push(subjectKey);
      if (verdict !== 'raise') continue;
      const what = group.labels.join(', ');
      await alertService.raise('system.disk-low', {
        subjectKey,
        title: `Low disk space: ${what}`,
        message: `${gib(group.free)} free of ${gib(group.total)} (${Math.round((group.free / group.total) * 100)}%) on the volume holding ${what} (${group.paths.join(', ')}). When it fills, backups and log writes fail. Free space, move the folder to a larger volume, or shorten the backup retention.`,
        data: { free: group.free, total: group.total, labels: group.labels, paths: group.paths },
      }, { bump: false });
    }
    // A volume that could not be read this pass keeps the alert it had.
    for (const volume of volumes) {
      if (volume.error && this.volumeSubjects.has(volume.path)) keep.push(this.volumeSubjects.get(volume.path));
    }
    await alertService.clearExcept('system.disk-low', keep);
  }

  async checkEventLoop() {
    const status = require('./system-status.service');
    const sampleIntervalMs = status.history[status.history.length - 1]?.intervalMs;
    const { verdict, median: value } = loopVerdict(status.history, { sampleIntervalMs });
    const subject = { subjectKey: 'backend' };
    if (verdict === 'clear') await alertService.clear('system.event-loop', subject);
    else if (verdict === 'raise') {
      await alertService.raise('system.event-loop', {
        ...subject,
        title: 'NetHelper is responding slowly',
        message: `For the last ${duration(LOOP.windowMs)} the backend's event loop has been running about ${Math.round(value)} ms behind (99th percentile, typical sample), so API requests, pings and scheduled work all wait. System Status shows what is busy: a long-running job under Scheduled work, a queue backlog, or CPU at its limit.`,
        data: { medianP99Ms: value, windowMs: LOOP.windowMs },
      }, { bump: false });
    }
  }

  async checkDatabase() {
    const prisma = require('../config/database').getPrisma();
    const [row] = await prisma.$queryRaw`
      SELECT (SELECT count(*)::int FROM pg_stat_activity) AS connections,
             current_setting('max_connections')::int AS "maxConnections"`;
    const figures = { connections: Number(row?.connections), maxConnections: Number(row?.maxConnections) };
    const { verdict, share } = dbVerdict(figures);
    const subject = { subjectKey: 'database' };
    if (verdict === 'clear') await alertService.clear('system.db-connections', subject);
    else if (verdict === 'raise') {
      await alertService.raise('system.db-connections', {
        ...subject,
        title: 'Database is near its connection limit',
        message: `PostgreSQL has ${figures.connections} of ${figures.maxConnections} connections in use (${Math.round(share * 100)}%), counting every database on the server. At the limit new connections are refused and NetHelper's requests fail. Raise max_connections, or lower connection_limit in DATABASE_URL if other applications share the server.`,
        data: figures,
      }, { bump: false });
    }
  }

  async checkLiveMonitor() {
    const liveMonitor = require('./live/state-monitor.service');
    const stats = liveMonitor.stats();
    const subject = { subjectKey: 'live-monitor' };
    // Only at the limit is anything refused: skip the count otherwise.
    if (!stats.enabled || stats.monitors < stats.limit) {
      await alertService.clear('live.capacity', subject);
      return;
    }
    // Only the Always rows the monitor could hold (an IP and a live transport):
    // the rest are refused for another reason, and a higher limit wouldn't help.
    const rows = await require('../config/database').getPrisma().device.findMany({ where: { liveMonitoring: true } });
    const wanted = rows.filter((device) => !liveMonitor.unsupportedReason(device)).length;
    const { verdict, missing } = liveVerdict(stats, wanted);
    if (verdict === 'clear') await alertService.clear('live.capacity', subject);
    else {
      await alertService.raise('live.capacity', {
        ...subject,
        title: 'Live monitoring is at its limit',
        message: `${missing} device${missing === 1 ? '' : 's'} with Always monitor on ${missing === 1 ? 'is' : 'are'} not being monitored: the live monitor holds its limit of ${stats.limit} sessions (LIVE_MAX_CONNECTIONS). Their port and PoE events are not recorded. Turn Always monitor off where it isn't needed, or raise the limit.`,
        data: { limit: stats.limit, monitors: stats.monitors, always: stats.always, wanted },
      }, { bump: false });
    }
  }
}

const service = new HealthWatchService();
module.exports = service;
module.exports.HealthWatchService = HealthWatchService;
module.exports.diskVerdict = diskVerdict;
module.exports.groupVolumes = groupVolumes;
module.exports.loopVerdict = loopVerdict;
module.exports.dbVerdict = dbVerdict;
module.exports.liveVerdict = liveVerdict;
module.exports.GIB = GIB;
