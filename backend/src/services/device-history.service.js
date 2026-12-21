/**
 * A device's history for the device page's History tab: one status lane per
 * point of view (ping from NetHelper, the device's cloud) built from the
 * `ping.*` and `cloud.*` DeviceEvents, a combined lane showing where the two
 * disagree (effectiveStatus), and point-in-time markers (config backups,
 * restarts), plus the hourly ping response time and loss (responseTime,
 * from ping-rollup.service.js).
 *
 * Each service check on the device has a lane of its own (CheckEvent:
 * up/degraded/down/paused, each segment with the result line that started
 * it) and its hourly latency (`latency`, check-rollup.service.js). A watched
 * device whose status a check decides (checks/device-status.js) also has a
 * Status lane: the deciding check where it is known (`check.*` DeviceEvents),
 * else ping. Availability follows that Status lane. The `check.*` events get
 * a lane of their own (key `check`) only when no check on the device decides
 * now (its deciding check was deleted or moved within the window).
 *
 * Lanes come only from recorded transitions. Time before a lane's first
 * known state is 'unknown', never guessed: ping states are recorded since
 * 2026-10-22, and events are pruned after DEVICE_EVENT_RETENTION_DAYS.
 */

const { getPrisma } = require('../config/database');
const { effectiveStatus } = require('../utils/device-status');
const pingRollup = require('./ping-rollup.service');
const checkRollup = require('./checks/check-rollup.service');

const HOUR_MS = 3600 * 1000;
const MAX_RANGE_MS = 90 * 24 * HOUR_MS;
const RANGES = { '4h': 4 * HOUR_MS, '24h': 24 * HOUR_MS, '7d': 7 * 24 * HOUR_MS, '30d': 30 * 24 * HOUR_MS };
// What availability() reports by default (a watched device's Overview).
const AVAILABILITY_RANGES = ['24h', '7d', '30d'];

class HistoryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HistoryError';
    this.statusCode = 400;
  }
}

/**
 * The window to show: `range` (4h|24h|7d|30d) ending now, or explicit
 * `from`/`to` ISO timestamps (at most 90 days).
 */
function resolveWindow({ range, from, to } = {}, now = new Date()) {
  if (from || to) {
    const end = to ? new Date(to) : now;
    const start = from ? new Date(from) : new Date(end.getTime() - RANGES['24h']);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new HistoryError('from/to must be ISO timestamps');
    if (start >= end) throw new HistoryError('from must be before to');
    if (end - start > MAX_RANGE_MS) throw new HistoryError('The window is at most 90 days');
    return { from: start, to: end };
  }
  const span = RANGES[range || '24h'];
  if (!span) throw new HistoryError(`range must be one of ${Object.keys(RANGES).join(', ')}`);
  return { from: new Date(now.getTime() - span), to: now };
}

/**
 * Segments covering [from, to] for one lane.
 * @param {Array<{occurredAt, type}>} events - in the window, oldest first
 * @param {{type}|null} prior - the lane's last event before `from`
 * @param {string} prefix - 'ping.' | 'cloud.'
 * @returns {Array<{from: Date, to: Date, state: string}>}
 */
function buildSegments(events, prior, prefix, from, to) {
  const segments = [];
  let state = prior ? prior.type.slice(prefix.length) : 'unknown';
  let start = from;
  for (const event of events) {
    const at = new Date(event.occurredAt);
    const next = event.type.slice(prefix.length);
    if (at <= start) {
      state = next;
      continue;
    }
    if (next === state) continue;
    segments.push({ from: start, to: at, state });
    state = next;
    start = at;
  }
  segments.push({ from: start, to, state });
  return segments;
}

const stateAt = (segments, t) => segments.find((s) => s.from <= t && t < s.to)?.state ?? segments[segments.length - 1]?.state;

/**
 * Where ping and the cloud agree or not, as effectiveStatus() would show it
 * at each moment. 'warning' segments carry why: 'cloud-only' (the cloud sees
 * it, ping doesn't) or 'ping-only' (it answers ping, the cloud says offline).
 */
function combineSegments(ping, cloud, from, to) {
  const cuts = [...new Set([from, to, ...ping.map((s) => s.from), ...cloud.map((s) => s.from)]
    .map((d) => d.getTime()))].sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const t = new Date(cuts[i]);
    const p = stateAt(ping, t);
    // A device removed from its cloud has no cloud view any more.
    const c = stateAt(cloud, t) === 'removed' ? 'unknown' : stateAt(cloud, t);
    let state;
    let reason = null;
    if (p === 'unknown' && c === 'unknown') state = 'unknown';
    else {
      state = effectiveStatus({
        managementMode: 'cloud',
        pingStatus: p === 'unknown' ? null : p,
        cloudStatus: c === 'unknown' ? null : c,
      });
      if (state === 'warning') reason = p === 'online' ? 'ping-only' : 'cloud-only';
    }
    const last = segments[segments.length - 1];
    if (last && last.state === state && (last.reason || null) === reason) last.to = new Date(cuts[i + 1]);
    else segments.push({ from: t, to: new Date(cuts[i + 1]), state, ...(reason && { reason }) });
  }
  return segments;
}

/**
 * One lane over another: `primary`'s state wherever it is known, else
 * `fallback`'s (the Status lane: a deciding check, else ping). Pure.
 */
function overlaySegments(primary, fallback, from, to) {
  const cuts = [...new Set([from, to, ...primary.map((s) => s.from), ...fallback.map((s) => s.from)]
    .map((d) => new Date(d).getTime()))].sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const t = new Date(cuts[i]);
    const p = stateAt(primary, t);
    const fromCheck = p !== undefined && p !== 'unknown';
    const state = fromCheck ? p : (stateAt(fallback, t) ?? 'unknown');
    const source = fromCheck ? 'check' : 'ping';
    const last = segments[segments.length - 1];
    if (last && last.state === state && last.source === source) last.to = new Date(cuts[i + 1]);
    else segments.push({ from: t, to: new Date(cuts[i + 1]), state, source });
  }
  return segments;
}

async function laneEvents(deviceId, prefix, from, to) {
  const prisma = getPrisma();
  const [prior, events] = await Promise.all([
    prisma.deviceEvent.findFirst({
      where: { deviceId, type: { startsWith: prefix }, occurredAt: { lt: from } },
      orderBy: { occurredAt: 'desc' },
      select: { type: true, occurredAt: true, data: true },
    }),
    prisma.deviceEvent.findMany({
      where: { deviceId, type: { startsWith: prefix }, occurredAt: { gte: from, lte: to } },
      orderBy: { occurredAt: 'asc' },
      select: { type: true, occurredAt: true, data: true, source: true },
    }),
  ]);
  return { prior, events };
}

/**
 * Availability over status segments: the share of the time with a known state
 * that the device answered. Time with no data ('unknown': before the first
 * recorded state, or while not pinged) counts for neither side, so uptimePct
 * is null when nothing is known. 'warning' (a deciding check's degraded: it
 * answered, slowly or not as expected) counts as up; ping lanes never hold
 * it. Pure.
 */
function availabilityOf(segments) {
  let upMs = 0;
  let downMs = 0;
  let outages = 0;
  for (const s of segments) {
    const ms = new Date(s.to) - new Date(s.from);
    if (s.state === 'online' || s.state === 'warning') upMs += ms;
    else if (s.state === 'offline') {
      downMs += ms;
      outages += 1;
    }
  }
  const knownMs = upMs + downMs;
  return { uptimePct: knownMs ? Math.round((upMs / knownMs) * 1000) / 10 : null, outages, downMs, knownMs };
}

/**
 * Each device's events with one prefix since `earliest`, and its last one before.
 * @returns {Promise<{priorOf: Map, eventsOf: Map}>}
 */
async function fleetLaneEvents(ids, prefix, earliest, now) {
  const prisma = getPrisma();
  const where = { deviceId: { in: ids }, type: { startsWith: prefix } };
  const [priors, events] = await Promise.all([
    // Each device's state going into the longest window
    prisma.deviceEvent.findMany({
      where: { ...where, occurredAt: { lt: earliest } },
      orderBy: [{ deviceId: 'asc' }, { occurredAt: 'desc' }],
      distinct: ['deviceId'],
      select: { deviceId: true, type: true, occurredAt: true },
    }),
    prisma.deviceEvent.findMany({
      where: { ...where, occurredAt: { gte: earliest, lte: now } },
      orderBy: { occurredAt: 'asc' },
      select: { deviceId: true, type: true, occurredAt: true },
    }),
  ]);
  const priorOf = new Map(priors.map((p) => [p.deviceId, p]));
  const eventsOf = new Map();
  for (const e of events) {
    if (!eventsOf.has(e.deviceId)) eventsOf.set(e.deviceId, []);
    eventsOf.get(e.deviceId).push(e);
  }
  return { priorOf, eventsOf };
}

/**
 * Availability of several devices per window (any of RANGES; default 24h, 7d, 30d),
 * from the same events as the History tab's Status: a deciding service
 * check's `check.*` where it knows, else `ping.*` (monthly figures from the
 * hourly ping history are ping-rollup.service.js months()).
 * @returns {Promise<Map<string, Object<string, {uptimePct, outages, downMs, knownMs}>>>}
 */
async function availability(deviceIds, ranges = AVAILABILITY_RANGES, now = new Date()) {
  const out = new Map();
  const ids = [...new Set(deviceIds)];
  const windows = ranges.filter((r) => RANGES[r]);
  if (!ids.length || !windows.length) return out;
  const earliest = new Date(now.getTime() - Math.max(...windows.map((r) => RANGES[r])));
  const [ping, check] = await Promise.all([
    fleetLaneEvents(ids, 'ping.', earliest, now),
    fleetLaneEvents(ids, 'check.', earliest, now),
  ]);
  for (const id of ids) {
    const entry = {};
    const hasCheck = check.priorOf.has(id) || check.eventsOf.has(id);
    // buildSegments folds events before a window's start into its starting state
    for (const r of windows) {
      const from = new Date(now.getTime() - RANGES[r]);
      const pingSegments = buildSegments(ping.eventsOf.get(id) || [], ping.priorOf.get(id) || null, 'ping.', from, now);
      const segments = hasCheck
        ? overlaySegments(buildSegments(check.eventsOf.get(id) || [], check.priorOf.get(id) || null, 'check.', from, now), pingSegments, from, now)
        : pingSegments;
      entry[r] = availabilityOf(segments);
    }
    out.set(id, entry);
  }
  return out;
}

// Checks shown as lanes, at most (a device rarely has more than a few).
const MAX_CHECK_LANES = 20;

/**
 * Segments of one check's lane from its status changes (CheckEvent), each
 * carrying the result line and latency of the event that started it. Pure.
 * @param {Array<{occurredAt, status, message, latencyMs}>} events - in the window, oldest first
 * @param {{status, message, latencyMs}|null} prior - the last change before `from`
 */
function checkSegments(events, prior, from, to) {
  const segments = [];
  let current = prior
    ? { state: prior.status, message: prior.message || null, latencyMs: prior.latencyMs ?? null }
    : { state: 'unknown', message: null, latencyMs: null };
  let start = from;
  for (const e of events) {
    const at = new Date(e.occurredAt);
    const next = { state: e.status, message: e.message || null, latencyMs: e.latencyMs ?? null };
    if (at <= start) {
      current = next;
      continue;
    }
    segments.push({ from: start, to: at, ...current });
    current = next;
    start = at;
  }
  segments.push({ from: start, to, ...current });
  return segments;
}

/** One lane per service check on the device, deciding check first. */
async function checkLanes(deviceId, from, to) {
  const prisma = getPrisma();
  const checks = await prisma.serviceCheck.findMany({
    where: { deviceId },
    select: {
      id: true, name: true, type: true, decidesStatus: true, enabled: true,
    },
    orderBy: [{ decidesStatus: 'desc' }, { name: 'asc' }],
    take: MAX_CHECK_LANES,
  });
  if (!checks.length) return [];
  const ids = checks.map((c) => c.id);
  const select = {
    checkId: true, occurredAt: true, status: true, message: true, latencyMs: true,
  };
  const [events, priors, latency] = await Promise.all([
    prisma.checkEvent.findMany({
      where: { checkId: { in: ids }, occurredAt: { gte: from, lte: to } },
      orderBy: { occurredAt: 'asc' },
      select,
    }),
    Promise.all(ids.map((checkId) => prisma.checkEvent.findFirst({
      where: { checkId, occurredAt: { lt: from } }, orderBy: { occurredAt: 'desc' }, select,
    }))),
    checkRollup.pointsFor(ids, from, to),
  ]);
  return checks.map((c, i) => ({
    key: `check:${c.id}`,
    kind: 'check',
    checkId: c.id,
    label: c.name,
    type: c.type,
    decides: c.decidesStatus,
    enabled: c.enabled,
    segments: checkSegments(events.filter((e) => e.checkId === c.id), priors[i], from, to),
    latency: latency.get(c.id) || [],
  }));
}

/**
 * @returns {Promise<{from, to, lanes, markers}|null>} null when the device doesn't exist
 */
async function getHistory(deviceId, query = {}) {
  const { from, to } = resolveWindow(query);
  const prisma = getPrisma();
  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    select: {
      id: true, managementMode: true, ipAddress: true, cloudIntegrationId: true,
      cloudIntegration: { select: { name: true, provider: true } },
    },
  });
  if (!device) return null;

  // A device released from its cloud (cloud.removed) keeps its cloud lane.
  const hasCloud = device.managementMode === 'cloud' || Boolean(device.cloudIntegrationId)
    || Boolean(await prisma.deviceEvent.findFirst({
      where: { deviceId, type: { startsWith: 'cloud.' } },
      select: { id: true },
    }));
  const [ping, cloud, check, backups, priorBackup, restarts, responseTime, perCheck] = await Promise.all([
    laneEvents(deviceId, 'ping.', from, to),
    hasCloud ? laneEvents(deviceId, 'cloud.', from, to) : null,
    // A deciding service check, now or within the window (check.* events)
    laneEvents(deviceId, 'check.', from, to),
    prisma.configBackup.findMany({
      where: { deviceId, createdAt: { gte: from, lte: to }, status: { in: ['success', 'failed'] } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, createdAt: true, status: true, trigger: true, hasChanges: true, error: true, warning: true },
    }),
    // The success before the window, so the first change in it has a "since".
    prisma.configBackup.findFirst({
      where: { deviceId, createdAt: { lt: from }, status: 'success' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true },
    }),
    prisma.deviceEvent.findMany({
      where: { deviceId, type: 'device.restarted', occurredAt: { gte: from, lte: to } },
      orderBy: { occurredAt: 'asc' },
      select: { occurredAt: true, source: true, data: true },
    }),
    // Hourly response time and loss (ping-rollup.service.js); an empty list
    // when the device wasn't pinged in the window.
    pingRollup.hours(deviceId, from, to),
    checkLanes(deviceId, from, to),
  ]);

  const pingSegments = buildSegments(ping.events, ping.prior, 'ping.', from, to);
  const lanes = [{
    key: 'ping',
    label: 'Ping from NetHelper',
    segments: pingSegments,
    events: ping.events.map((e) => ({ at: e.occurredAt, state: e.type.slice(5), data: e.data })),
  }];
  if (cloud) {
    const cloudSegments = buildSegments(cloud.events, cloud.prior, 'cloud.', from, to);
    // Without an integration (released), the newest event says which it was.
    const named = [...cloud.events].reverse().find((e) => e.data?.integrationName) || cloud.prior;
    lanes.push({
      key: 'cloud',
      label: device.cloudIntegration?.name || named?.data?.integrationName || 'Cloud',
      provider: device.cloudIntegration?.provider || named?.data?.provider || null,
      segments: cloudSegments,
      events: cloud.events.map((e) => ({ at: e.occurredAt, state: e.type.slice(6), data: e.data })),
    });
    lanes.push({ key: 'combined', label: 'Combined', segments: combineSegments(pingSegments, cloudSegments, from, to) });
  }
  lanes.push(...perCheck);
  let statusSegments = pingSegments;
  if (check.prior || check.events.length) {
    const decidingSegments = buildSegments(check.events, check.prior, 'check.', from, to);
    // The deciding check's own lane shows it; a lane of check.* events only
    // when no check on the device decides now.
    if (!perCheck.some((l) => l.decides)) {
      const named = [...check.events].reverse().find((e) => e.data?.checkName) || (check.prior?.data?.checkName ? check.prior : null);
      lanes.push({
        key: 'check',
        label: named ? `Check: ${named.data.checkName}` : 'Check',
        segments: decidingSegments,
        events: check.events.map((e) => ({ at: e.occurredAt, state: e.type.slice(6), data: e.data })),
      });
    }
    statusSegments = overlaySegments(decidingSegments, pingSegments, from, to);
    lanes.push({ key: 'status', label: 'Status', segments: statusSegments });
  }

  // A backup that found a change brackets it: the config changed on the
  // device some time after the previous successful backup.
  const markers = [];
  // `changedSinceId` is that backup, so the page can open the diff between the two.
  let lastSuccess = priorBackup || null;
  for (const b of backups) {
    markers.push({
      kind: 'backup',
      at: b.createdAt,
      id: b.id,
      status: b.status,
      trigger: b.trigger,
      changed: b.status === 'success' && b.hasChanges === true,
      ...(b.status === 'success' && b.hasChanges && lastSuccess && {
        changedSince: lastSuccess.createdAt,
        changedSinceId: lastSuccess.id,
      }),
      ...(b.error && { error: b.error }),
      ...(b.warning && { warning: b.warning }),
    });
    if (b.status === 'success') lastSuccess = b;
  }
  for (const r of restarts) markers.push({ kind: 'restart', at: r.occurredAt, source: r.source });
  markers.sort((a, b) => new Date(a.at) - new Date(b.at));

  return { from, to, lanes, markers, availability: availabilityOf(statusSegments), responseTime };
}

module.exports = {
  getHistory, resolveWindow, buildSegments, checkSegments, combineSegments, overlaySegments, availability, availabilityOf, HistoryError, RANGES,
};
