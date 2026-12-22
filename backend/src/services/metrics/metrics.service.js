/**
 * Metrics for outside monitoring tools (ROADMAP item 27, phase A): what
 * NetHelper knows, in the Prometheus text format at `GET /metrics`, for
 * Prometheus, VictoriaMetrics, Grafana Alloy or Zabbix (HTTP agent item with
 * Prometheus preprocessing) to scrape, store and alert on.
 *
 * NetHelper keeps no time series of its own (the boundary in
 * docs/MULTI_VENDOR_ROADMAP.md §8l): these are current values, read from the
 * database and the in-memory services at scrape time. The outside tool keeps
 * the history.
 *
 * Who sees what (an API token with the `metrics` data class):
 *   - device series: every device in the token's device scope; nothing per
 *     network client, MAC or port (cardinality and privacy)
 *   - cloud integrations: name, provider and last sync, as every signed-in
 *     role sees them on Settings → API Credentials
 *   - NetHelper's own health (scheduled jobs, ping sweeps, queues, app
 *     backups, the process): only while the token's effective role is admin,
 *     like System Status
 *
 * Each section is read alone with a timeout: a failing one is left out and
 * reported by `nethelper_metrics_section_ok{section}` 0, the rest still
 * answer. A rendered scrape is cached per access for METRICS_CACHE_SECONDS,
 * and concurrent scrapes of the same access share one build.
 */
const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const { withTimeout } = require('../../utils/with-timeout');
const { effectiveStatus } = require('../../utils/device-status');
const { formatFamilies, toSeconds } = require('../../utils/prom-format');
const { version: APP_VERSION } = require('../../../package.json');

const SECTION_TIMEOUT_MS = 10 * 1000;
const STATUSES = ['online', 'warning', 'offline', 'maintenance', 'unknown'];
const UNRESOLVED = ['open', 'acknowledged'];
const QUEUE_STATES = ['waiting', 'active', 'delayed', 'failed'];
const MAX_CACHE_ENTRIES = 50;

const gauge = (name, help, samples) => ({ name, help, type: 'gauge', samples });
const counter = (name, help, samples) => ({ name, help, type: 'counter', samples });
const deviceClass = (device) => (device.type === 'endpoint' ? 'watched' : 'network');
const isNetworkGear = (device) => device.type !== 'endpoint';

function cacheMs() {
  const seconds = Number(process.env.METRICS_CACHE_SECONDS ?? 15);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 15000;
}

/** The token's device scope as a Prisma where (scope from the tool registry's resolveScope). */
const scopedDevices = (scope) => (scope.all ? {} : scope.where);
const scopedVia = (scope) => (scope.all ? {} : scope.whereVia('device'));

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

async function deviceSection(prisma, { scope }) {
  const devices = await prisma.device.findMany({
    where: scopedDevices(scope),
    select: {
      id: true,
      name: true,
      ipAddress: true,
      type: true,
      vendor: true,
      platform: true,
      location: true,
      managementMode: true,
      pingEnabled: true,
      pingStatus: true, checkStatus: true,
      pingResponseTime: true,
      pingLastSeen: true,
      cloudStatus: true,
    },
    orderBy: { name: 'asc' },
  });
  const ids = devices.map((d) => d.id);
  const inIds = { deviceId: { in: ids } };
  const [lastSuccess, lastChange, alerts, clients] = ids.length ? await Promise.all([
    prisma.configBackup.groupBy({ by: ['deviceId'], where: { ...inIds, status: 'success' }, _max: { createdAt: true } }),
    prisma.configBackup.groupBy({ by: ['deviceId'], where: { ...inIds, status: 'success', hasChanges: true }, _max: { createdAt: true } }),
    prisma.alert.groupBy({ by: ['deviceId'], where: { ...inIds, status: { in: UNRESOLVED } }, _count: { _all: true } }),
    prisma.portClient.groupBy({ by: ['deviceId'], where: { ...inIds, state: 'present' }, _count: { _all: true } }),
  ]) : [[], [], [], []];
  const maxAt = (rows) => new Map(rows.map((r) => [r.deviceId, r._max.createdAt]));
  const counts = (rows) => new Map(rows.map((r) => [r.deviceId, r._count._all]));
  const successAt = maxAt(lastSuccess);
  const changeAt = maxAt(lastChange);
  const alertCount = counts(alerts);
  const clientCount = counts(clients);

  const info = [];
  const status = [];
  const pingUp = [];
  const rtt = [];
  const seen = [];
  const cloudUp = [];
  const backupAt = [];
  const changedAt = [];
  const openAlerts = [];
  const portClients = [];
  for (const d of devices) {
    const id = { device_id: d.id };
    info.push({
      labels: {
        device_id: d.id,
        name: d.name,
        ip: d.ipAddress || '',
        class: deviceClass(d),
        type: d.type,
        vendor: d.vendor,
        platform: d.platform || '',
        management_mode: d.managementMode,
        location: d.location || '',
      },
      value: 1,
    });
    const current = effectiveStatus(d);
    for (const s of STATUSES) status.push({ labels: { ...id, status: s }, value: current === s ? 1 : 0 });
    // Ping series only where the ping monitor has a settled answer.
    if (d.pingEnabled !== false && (d.pingStatus === 'online' || d.pingStatus === 'offline')) {
      pingUp.push({ labels: id, value: d.pingStatus === 'online' ? 1 : 0 });
      if (d.pingStatus === 'online' && d.pingResponseTime != null) rtt.push({ labels: id, value: d.pingResponseTime / 1000 });
    }
    seen.push({ labels: id, value: toSeconds(d.pingLastSeen) });
    if (d.managementMode === 'cloud') cloudUp.push({ labels: id, value: d.cloudStatus === 'online' ? 1 : 0 });
    if (isNetworkGear(d)) {
      backupAt.push({ labels: id, value: toSeconds(successAt.get(d.id)) });
      changedAt.push({ labels: id, value: toSeconds(changeAt.get(d.id)) });
    }
    openAlerts.push({ labels: id, value: alertCount.get(d.id) || 0 });
    if (d.type === 'switch') portClients.push({ labels: id, value: clientCount.get(d.id) || 0 });
  }

  return [
    gauge('nethelper_device_info', 'A device NetHelper knows, with its descriptive labels (value always 1). Join on device_id.', info),
    gauge('nethelper_device_status', 'The device\'s displayed status (ping first, then its cloud): 1 for the current one.', status),
    gauge('nethelper_device_ping_up', 'Whether the device answers NetHelper\'s ping monitor (absent: ping off or no answer yet).', pingUp),
    gauge('nethelper_device_ping_rtt_seconds', 'The last ping round-trip time while the device answers.', rtt),
    gauge('nethelper_device_ping_last_seen_timestamp_seconds', 'When the device last answered ping.', seen),
    gauge('nethelper_device_cloud_up', 'Whether the device\'s cloud (Central, Mist, Meraki) reports it online; cloud-managed devices only.', cloudUp),
    gauge('nethelper_device_config_backup_last_success_timestamp_seconds', 'When the device\'s configuration was last backed up successfully (network gear).', backupAt),
    gauge('nethelper_device_config_last_change_timestamp_seconds', 'The newest successful backup that found a configuration change (network gear).', changedAt),
    gauge('nethelper_device_alerts_open', 'Unresolved NetHelper alerts on the device (open or acknowledged).', openAlerts),
    gauge('nethelper_device_port_clients', 'Wired clients Port Identity sees present on the switch now.', portClients),
  ];
}

async function alertSection(prisma, { scope }) {
  // A scoped token counts only alerts on its devices; an unscoped one also
  // counts alerts with no device (sync failures, NetHelper's own health).
  const rows = await prisma.alert.groupBy({
    by: ['rule', 'severity', 'status'],
    where: { status: { in: UNRESOLVED }, ...scopedVia(scope) },
    _count: { _all: true },
  });
  return [gauge(
    'nethelper_alerts',
    'Unresolved NetHelper alerts by rule, severity and status (open or acknowledged); combinations with none are absent.',
    rows.map((r) => ({ labels: { rule: r.rule, severity: r.severity, status: r.status }, value: r._count._all })),
  )];
}

async function cloudSection(prisma) {
  const integrations = await prisma.cloudIntegration.findMany({
    where: { isActive: true },
    select: { id: true, name: true, provider: true },
    orderBy: { name: 'asc' },
  });
  const checks = integrations.length
    ? await prisma.cloudStatusCheck.findMany({ where: { integrationId: { in: integrations.map((i) => i.id) } } })
    : [];
  const byId = new Map(checks.map((c) => [c.integrationId, c]));
  const info = [];
  const syncOk = [];
  const syncedAt = [];
  const succeededAt = [];
  const listed = [];
  const checkedAt = [];
  for (const integration of integrations) {
    const id = { integration_id: integration.id };
    const check = byId.get(integration.id);
    info.push({ labels: { ...id, name: integration.name, provider: integration.provider }, value: 1 });
    if (check?.syncStatus) syncOk.push({ labels: id, value: check.syncStatus === 'success' ? 1 : 0 });
    syncedAt.push({ labels: id, value: toSeconds(check?.syncedAt) });
    succeededAt.push({ labels: id, value: toSeconds(check?.syncSucceededAt) });
    listed.push({ labels: id, value: check?.syncDevices ?? null });
    checkedAt.push({ labels: id, value: toSeconds(check?.checkedAt) });
  }
  return [
    gauge('nethelper_cloud_integration_info', 'An active cloud integration (value always 1).', info),
    gauge('nethelper_cloud_integration_sync_ok', 'Whether the integration\'s last device sync succeeded.', syncOk),
    gauge('nethelper_cloud_integration_last_sync_timestamp_seconds', 'When the integration\'s last device sync ran.', syncedAt),
    gauge('nethelper_cloud_integration_last_sync_success_timestamp_seconds', 'When the integration\'s device sync last succeeded.', succeededAt),
    gauge('nethelper_cloud_integration_devices', 'Devices the integration\'s last successful sync listed.', listed),
    gauge('nethelper_cloud_integration_last_status_check_timestamp_seconds', 'When the status refresh last read the integration.', checkedAt),
  ];
}

// A scoped token sees the checks on its devices; an unscoped one also the
// standalone checks (no device). Paused and not-yet-run checks have no
// up/latency samples (absent, never 0).
const MAX_CHECK_SERIES = 2000;
async function checkSection(prisma, { scope }) {
  const rows = await prisma.serviceCheck.findMany({
    where: scopedVia(scope),
    select: {
      id: true, name: true, type: true, deviceId: true, status: true, enabled: true, lastCheckedAt: true, lastLatencyMs: true, lastData: true,
    },
    orderBy: { name: 'asc' },
    take: MAX_CHECK_SERIES,
  });
  const info = [];
  const up = [];
  const degraded = [];
  const latency = [];
  const lastRun = [];
  const daysLeft = [];
  const expiry = [];
  for (const c of rows) {
    const id = { check_id: c.id };
    info.push({ labels: { ...id, device_id: c.deviceId || null, type: c.type, name: c.name }, value: 1 });
    const known = c.enabled && ['up', 'degraded', 'down'].includes(c.status);
    if (known) {
      up.push({ labels: { ...id, device_id: c.deviceId || null, type: c.type }, value: c.status !== 'down' });
      degraded.push({ labels: id, value: c.status === 'degraded' });
      if (c.status !== 'down') latency.push({ labels: id, value: c.lastLatencyMs != null ? c.lastLatencyMs / 1000 : null });
    }
    lastRun.push({ labels: id, value: toSeconds(c.lastCheckedAt) });
    if (c.type === 'tls' && c.lastData) {
      daysLeft.push({ labels: id, value: Number.isFinite(c.lastData.daysLeft) ? c.lastData.daysLeft : null });
      expiry.push({ labels: id, value: toSeconds(c.lastData.validTo) });
    }
  }
  return [
    gauge('nethelper_check_info', 'A service check (value always 1); device_id is absent for a standalone check.', info),
    gauge('nethelper_check_up', 'Whether the check\'s last status is up or degraded (1) or down (0); absent while paused or not run yet.', up),
    gauge('nethelper_check_degraded', 'Whether the check\'s last status is degraded (slow, or not quite as expected).', degraded),
    gauge('nethelper_check_latency_seconds', 'How long the check\'s last passing run took.', latency),
    gauge('nethelper_check_last_run_timestamp_seconds', 'When the check last ran.', lastRun),
    gauge('nethelper_check_certificate_days_left', 'Days until the certificate a TLS check last saw expires (negative: expired).', daysLeft),
    gauge('nethelper_check_certificate_expiry_timestamp_seconds', 'When the certificate a TLS check last saw expires.', expiry),
  ];
}

// --- Admin only: NetHelper's own health -----------------------------

async function jobSection() {
  const jobs = require('../run-stats').stats(); // eslint-disable-line global-require
  const at = (job) => ({ job: job.name });
  const withLast = jobs.filter((j) => j.last);
  return [
    gauge('nethelper_job_interval_seconds', 'How often the scheduled job is meant to run.', jobs.map((j) => ({ labels: at(j), value: j.intervalMs != null ? j.intervalMs / 1000 : null }))),
    gauge('nethelper_job_last_run_timestamp_seconds', 'When the job\'s last finished run started.', withLast.map((j) => ({ labels: at(j), value: toSeconds(j.last.at) }))),
    gauge('nethelper_job_last_run_duration_seconds', 'How long the job\'s last finished run took.', withLast.map((j) => ({ labels: at(j), value: j.last.durationMs != null ? j.last.durationMs / 1000 : null }))),
    gauge('nethelper_job_last_run_ok', 'Whether the job\'s last finished run succeeded.', withLast.map((j) => ({ labels: at(j), value: j.last.ok !== false }))),
    gauge('nethelper_job_running', 'Whether a run of the job is going on now.', jobs.map((j) => ({ labels: at(j), value: Boolean(j.running) }))),
    gauge('nethelper_job_overruns_24h', 'Scheduled runs in the last 24 hours that took longer than the interval.', jobs.map((j) => ({ labels: at(j), value: j.overruns }))),
    gauge('nethelper_job_failures_24h', 'Runs in the last 24 hours that failed.', jobs.map((j) => ({ labels: at(j), value: j.failed }))),
    counter('nethelper_job_skipped_total', 'Scheduled runs skipped because the previous run was still going, since NetHelper started.', jobs.map((j) => ({ labels: at(j), value: j.skipped }))),
  ];
}

async function pingSection() {
  const stats = await require('../ping-monitor.service').stats(); // eslint-disable-line global-require
  if (!stats.enabled) return [gauge('nethelper_ping_monitor_enabled', 'Whether the ping monitor runs.', [{ value: 0 }])];
  const last = stats.last || {};
  return [
    gauge('nethelper_ping_monitor_enabled', 'Whether the ping monitor runs.', [{ value: 1 }]),
    gauge('nethelper_ping_sweep_interval_seconds', 'How often a ping sweep starts.', [{ value: stats.config.intervalMs / 1000 }]),
    gauge('nethelper_ping_sweep_last_timestamp_seconds', 'When the last ping sweep started.', [{ value: toSeconds(last.at) }]),
    gauge('nethelper_ping_sweep_last_duration_seconds', 'How long the last ping sweep took.', [{ value: last.durationMs != null ? last.durationMs / 1000 : null }]),
    gauge('nethelper_ping_sweep_last_devices', 'Devices in the last ping sweep, by result.', [
      { labels: { result: 'answered' }, value: last.answered ?? null },
      { labels: { result: 'missed' }, value: last.missed ?? null },
      { labels: { result: 'not_pinged' }, value: last.notPinged ?? null },
    ]),
    gauge('nethelper_ping_sweep_overruns_24h', 'Ping sweeps in the last 24 hours that took longer than the interval.', [{ value: stats.overruns }]),
  ];
}

async function queueSection() {
  const { listQueues } = require('../../config/bull'); // eslint-disable-line global-require
  const samples = [];
  await Promise.all(listQueues().map(async ({ name, queue }) => {
    const counts = await queue.getJobCounts();
    for (const state of QUEUE_STATES) samples.push({ labels: { queue: name, state }, value: counts?.[state] ?? null });
  }));
  samples.sort((a, b) => a.labels.queue.localeCompare(b.labels.queue) || QUEUE_STATES.indexOf(a.labels.state) - QUEUE_STATES.indexOf(b.labels.state));
  return [gauge('nethelper_queue_jobs', 'Background jobs per queue and state (failed jobs are those Bull still keeps).', samples)];
}

async function appBackupSection(prisma) {
  const [last, lastSuccess] = await Promise.all([
    prisma.appBackupRun.findFirst({ where: { status: { in: ['success', 'failed'] } }, orderBy: { startedAt: 'desc' }, select: { status: true, finishedAt: true, startedAt: true } }),
    prisma.appBackupRun.findFirst({ where: { status: 'success' }, orderBy: { startedAt: 'desc' }, select: { finishedAt: true, startedAt: true } }),
  ]);
  return [
    gauge('nethelper_app_backup_last_run_ok', 'Whether NetHelper\'s last application backup succeeded.', last ? [{ value: last.status === 'success' }] : []),
    gauge('nethelper_app_backup_last_success_timestamp_seconds', 'When NetHelper\'s last successful application backup finished.', lastSuccess ? [{ value: toSeconds(lastSuccess.finishedAt || lastSuccess.startedAt) }] : []),
  ];
}

async function processSection() {
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  return [
    gauge('process_resident_memory_bytes', 'Resident memory of the NetHelper backend.', [{ value: memory.rss }]),
    gauge('nodejs_heap_used_bytes', 'V8 heap in use.', [{ value: memory.heapUsed }]),
    counter('process_cpu_seconds_total', 'CPU time the backend has used.', [{ value: (cpu.user + cpu.system) / 1e6 }]),
    gauge('process_start_time_seconds', 'When the backend process started.', [{ value: Math.round(Date.now() / 1000 - process.uptime()) }]),
  ];
}

const SECTIONS = [
  { name: 'devices', read: deviceSection },
  { name: 'alerts', read: alertSection },
  { name: 'cloud', read: cloudSection },
  { name: 'checks', read: checkSection },
  { name: 'jobs', read: jobSection, admin: true },
  { name: 'ping', read: pingSection, admin: true },
  { name: 'queues', read: queueSection, admin: true },
  { name: 'app_backup', read: appBackupSection, admin: true },
  { name: 'process', read: processSection, admin: true },
];

/* ------------------------------------------------------------------ */
/* Building and caching                                                */
/* ------------------------------------------------------------------ */

/**
 * Every family the access may see, sections read in parallel.
 * @param {{ role, deviceScope }} access  api-token.service effectiveAccess()
 * @param {{ resolveScope?: Function }} [deps]
 */
async function collect(access, { resolveScope } = {}) {
  const started = Date.now();
  const prisma = getPrisma();
  const resolve = resolveScope || require('../ai/tools/registry').resolveScope; // eslint-disable-line global-require
  const scope = await resolve(access.deviceScope);
  const admin = access.role === 'admin';
  const sections = SECTIONS.filter((s) => admin || !s.admin);
  const results = await Promise.all(sections.map(async (section) => {
    try {
      const families = await withTimeout(Promise.resolve().then(() => section.read(prisma, { scope })), SECTION_TIMEOUT_MS, `metrics ${section.name}`);
      return { name: section.name, ok: true, families };
    } catch (error) {
      logger.warn('Metrics section failed', { section: section.name, message: error.message });
      return { name: section.name, ok: false, families: [] };
    }
  }));
  return [
    gauge('nethelper_info', 'The NetHelper version answering (value always 1).', [{ labels: { version: APP_VERSION }, value: 1 }]),
    ...results.flatMap((r) => r.families),
    gauge('nethelper_metrics_section_ok', 'Whether each section of this scrape was read (0: left out after an error or timeout).', results.map((r) => ({ labels: { section: r.name }, value: r.ok }))),
    gauge('nethelper_metrics_build_seconds', 'How long building this scrape took.', [{ value: (Date.now() - started) / 1000 }]),
  ];
}

const cache = new Map(); // key -> { at, value } | { pending }

const cacheKey = (access) => {
  const groupIds = access.deviceScope?.groupIds;
  return `${access.role === 'admin' ? 'admin' : 'user'}:${Array.isArray(groupIds) ? [...groupIds].sort().join(',') : '*'}`;
};

/**
 * The exposition text for an access, from the cache while it is fresh.
 * @returns {Promise<string>}
 */
/**
 * The cached result of build() for this kind of answer and access: kept for
 * METRICS_CACHE_SECONDS, and concurrent callers share one pending build.
 * Also used by the inventory feed (inventory.service.js).
 */
async function cached(kind, access, build) {
  const key = `${kind}|${cacheKey(access)}`;
  const hit = cache.get(key);
  const ttl = cacheMs();
  if (hit?.value !== undefined && Date.now() - hit.at < ttl) return hit.value;
  if (hit?.pending) return hit.pending;
  if (!hit && cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  const pending = build();
  cache.set(key, { ...hit, pending });
  try {
    const value = await pending;
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}

async function render(access, deps) {
  return cached('metrics', access, () => collect(access, deps).then(formatFamilies));
}

function clearCache() {
  cache.clear();
}

module.exports = {
  collect, render, cached, clearCache, cacheKey, scopedDevices, scopedVia, SECTIONS, STATUSES, UNRESOLVED,
};
