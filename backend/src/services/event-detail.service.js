/**
 * One Activity item or alert in detail (GET /activity/:id): what it means and
 * what to check (constants/event-guides.js), whether it is still so, and what
 * NetHelper already knows that bears on it.
 *
 * Read-only and from our own database: opening the panel never contacts a
 * device or a cloud, so it is quick, works for every role and costs the
 * network nothing. Anything that has to ask (address lookup, connection test)
 * is a next step the reader takes.
 *
 * Every block states what was recorded. None says why: other devices that
 * went offline at the same moment, or the state of the switch port a device
 * hangs off, are shown as facts beside it, never as its cause.
 *
 * Ids are the feed's: `event:<uuid>`, `backup:<uuid>`, `baseline:<uuid>`, `check:<uuid>`,
 * `alert:<uuid>[:opened|resolved]`, `cloud-alarm:<uuid>[:raised|cleared]`.
 * Without a phase, an alert or alarm shows its beginning (the Alerts page).
 * A block that can't be read is left out and logged; the rest still answer.
 */

const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../config/database');
const { parseActivityId } = require('../constants/activity');
const { WATCHED_TYPE } = require('../constants/watched-devices');
const { guideFor } = require('../constants/event-guides');
const { effectiveStatus } = require('../utils/device-status');
const { normalizeMac } = require('../utils/device-key');
const activity = require('./activity.service');
const deviceService = require('./device.service');
const portView = require('./ports/port-view.service');
const watchedDevices = require('./watched-device.service');
const { alarmPorts } = require('./ports/alarm-ports');
const logger = require('../utils/logger');

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NEARBY_MS = 15 * MINUTE_MS;
const ELSEWHERE_MS = 5 * MINUTE_MS;
const REPEAT_DAYS = 30;
const CONFIG_BEFORE_MS = 7 * DAY_MS;
const LIMITS = { nearby: 12, elsewhere: 8, repeats: 5, ports: 3, clients: 5, alerts: 5 };

const DEVICE_SELECT = {
  id: true, name: true, type: true, vendor: true, platform: true, model: true, serial: true, category: true,
  ipAddress: true, macAddress: true, location: true, firmwareVersion: true, managementMode: true,
  pingEnabled: true, pingStatus: true, pingLastSeen: true, pingResponseTime: true, checkStatus: true,
  cloudStatus: true, cloudCheckedAt: true, cloudLastSeen: true, offlineAckedAt: true, cloudIntegrationId: true,
  cloudIntegration: { select: { id: true, name: true, provider: true } },
};
const STATUS_SELECT = { id: true, name: true, type: true, pingStatus: true, checkStatus: true, cloudStatus: true, managementMode: true };
const deviceRef = (d) => (d ? { id: d.id, name: d.name, status: effectiveStatus(d) } : null);

// --- The item ---------------------------------------------------------------

/** The stored row and the feed item it makes, or null when it is gone. */
async function load(prisma, { kind, id, phase }) {
  if (kind === 'event') {
    const row = await prisma.deviceEvent.findUnique({ where: { id }, select: activity.SELECT.event });
    return row && { row, item: activity.eventItem(row) };
  }
  if (kind === 'backup') {
    const row = await prisma.configBackup.findUnique({ where: { id }, select: activity.SELECT.backup });
    return row && { row, item: activity.configItem(row) };
  }
  if (kind === 'baseline') {
    const row = await prisma.configBaseline.findUnique({ where: { id }, select: activity.SELECT.baseline });
    return row && { row, item: activity.baselineItem(row) };
  }
  if (kind === 'check') {
    const row = await prisma.checkEvent.findUnique({ where: { id }, select: activity.SELECT.check });
    return row && { row, item: activity.checkItem(row) };
  }
  if (kind === 'alert') {
    const row = await prisma.alert.findUnique({
      where: { id },
      select: {
        ...activity.SELECT.alert,
        data: true,
        dedupKey: true,
        occurrences: true,
        lastSeenAt: true,
        acknowledgedAt: true,
        acknowledgedBy: { select: { id: true, name: true } },
        acknowledgedByAutomation: { select: { id: true, name: true } },
      },
    });
    if (!row) return null;
    const { dedupKey: _key, ...shown } = row;
    const resolved = phase === 'resolved' && row.resolvedAt;
    return { row, item: { ...activity.alertItem(row, resolved ? 'resolved' : 'opened'), data: row.data || {} }, alert: shown };
  }
  const row = await prisma.cloudAlarm.findUnique({ where: { id }, select: { ...activity.SELECT['cloud-alarm'], integrationId: true } });
  if (!row) return null;
  const cleared = phase === 'cleared' && row.clearedAt;
  return { row, item: { ...activity.cloudAlarmItem(row, cleared ? 'cleared' : 'raised'), data: row.data || {} } };
}

// --- Is it still so? --------------------------------------------------------

/** "ping.offline" -> "ping."; "port.link.down" -> "port.link."; null for one-off events. */
function stateFamily(type) {
  if (/^(ping|cloud|monitor)\./.test(type)) return type.slice(0, type.indexOf('.') + 1);
  const port = /^port\.(link|poe|admin)\./.exec(type);
  return port ? `port.${port[1]}.` : null;
}

/**
 * { state: 'ongoing'|'over'|'moment', since, until, before }.
 * `moment` = something that happened, with nothing to end (a restart, a
 * config change). `before` is the state it replaced, so a recovery can say
 * how long the outage was.
 */
async function currentState(prisma, { row, item }) {
  const moment = { state: 'moment', since: item.at, until: null, before: null };
  if (item.kind === 'alert') {
    return { state: row.status === 'resolved' ? 'over' : 'ongoing', since: row.firstSeenAt, until: row.resolvedAt, before: null };
  }
  if (item.kind === 'cloud-alarm') {
    if (!row.stateful) return moment;
    return { state: row.status === 'active' ? 'ongoing' : 'over', since: row.raisedAt, until: row.clearedAt, before: null };
  }
  if (item.kind === 'check') {
    const where = { checkId: item.checkId };
    const [next, before] = await Promise.all([
      prisma.checkEvent.findFirst({ where: { ...where, occurredAt: { gt: item.at } }, orderBy: { occurredAt: 'asc' }, select: { status: true, occurredAt: true } }),
      prisma.checkEvent.findFirst({ where: { ...where, occurredAt: { lt: item.at } }, orderBy: { occurredAt: 'desc' }, select: { status: true, occurredAt: true } }),
    ]);
    return {
      state: next ? 'over' : 'ongoing',
      since: item.at,
      until: next?.occurredAt || null,
      before: before && { type: `check.${before.status}`, at: before.occurredAt },
    };
  }
  const family = item.kind === 'event' ? stateFamily(item.type) : null;
  if (!family) return moment;
  const where = { deviceId: item.deviceId, port: item.port, type: { startsWith: family } };
  const [next, before] = await Promise.all([
    prisma.deviceEvent.findFirst({ where: { ...where, occurredAt: { gt: item.at } }, orderBy: { occurredAt: 'asc' }, select: { type: true, occurredAt: true } }),
    prisma.deviceEvent.findFirst({ where: { ...where, occurredAt: { lt: item.at } }, orderBy: { occurredAt: 'desc' }, select: { type: true, occurredAt: true } }),
  ]);
  return {
    state: next ? 'over' : 'ongoing',
    since: item.at,
    until: next?.occurredAt || null,
    before: before && { type: before.type, at: before.occurredAt },
  };
}

// --- How often ---------------------------------------------------------------

// A recovery is counted by the problem it ended: "went offline 6 times".
const PROBLEM_OF = {
  'ping.online': 'ping.offline', 'cloud.online': 'cloud.offline', 'port.link.up': 'port.link.down', 'monitor.connected': 'monitor.disconnected',
};

/** { type, days, count, times }: the same thing on the same subject lately, this one included. */
async function repeats(prisma, { row, item }, now = Date.now()) {
  if (item.kind === 'baseline') return null; // a decision, not a symptom
  const kept = Number(process.env.DEVICE_EVENT_RETENTION_DAYS) || REPEAT_DAYS;
  const days = item.kind === 'event' ? Math.min(REPEAT_DAYS, kept) : REPEAT_DAYS;
  const since = new Date(now - days * DAY_MS);
  const read = async (model, where, column, type) => {
    const [count, rows] = await Promise.all([
      model.count({ where: { ...where, [column]: { gte: since } } }),
      model.findMany({ where: { ...where, [column]: { gte: since } }, orderBy: { [column]: 'desc' }, take: LIMITS.repeats, select: { [column]: true } }),
    ]);
    return { type, days, count, times: rows.map((r) => r[column]) };
  };
  if (item.kind === 'event') {
    const type = PROBLEM_OF[item.type] || item.type;
    // A first state (no data.previous) is a starting point, as in the feed.
    const first = stateFamily(type) && !type.startsWith('port.') && !type.startsWith('monitor.')
      ? { NOT: { data: { path: ['previous'], equals: Prisma.AnyNull } } } : {};
    return read(prisma.deviceEvent, { deviceId: item.deviceId, port: item.port, type, ...first }, 'occurredAt', type);
  }
  if (item.kind === 'alert') return read(prisma.alert, { dedupKey: row.dedupKey }, 'firstSeenAt', 'alert');
  if (item.kind === 'check') {
    const status = item.status === 'up' ? 'down' : item.status;
    return read(prisma.checkEvent, { checkId: item.checkId, status, previous: { notIn: ['unknown'] } }, 'occurredAt', `check.${status}`);
  }
  if (item.kind === 'config') {
    return read(prisma.configBackup, { deviceId: item.deviceId, status: 'success', hasChanges: true }, 'createdAt', 'config.changed');
  }
  const subject = item.deviceId ? { deviceId: item.deviceId } : { deviceId: null, siteName: item.siteName };
  return read(prisma.cloudAlarm, { integrationId: row.integrationId, type: row.type, ...subject }, 'raisedAt', 'cloud-alarm');
}

// --- Around it ---------------------------------------------------------------

/** The device's other feed items (port changes too) within 15 minutes, newest first. */
async function nearby(item) {
  const at = new Date(item.at).getTime();
  const { items } = await activity.list({
    deviceId: item.deviceId,
    categories: activity.CATEGORIES,
    before: new Date(at + NEARBY_MS).toISOString(),
    limit: 100,
  });
  const row = (id) => id.split(':').slice(0, 2).join(':');
  const near = items.filter((i) => new Date(i.at).getTime() >= at - NEARBY_MS && row(i.id) !== row(item.id));
  return { minutes: NEARBY_MS / MINUTE_MS, total: near.length, items: near.slice(0, LIMITS.nearby) };
}

/** When the trouble behind an item began: an alert can open minutes after its device went quiet. */
async function troubleStart(prisma, item) {
  if (item.kind !== 'alert' && item.kind !== 'cloud-alarm') return new Date(item.at);
  if (!item.deviceId) return new Date(item.at);
  const event = await prisma.deviceEvent.findFirst({
    where: {
      deviceId: item.deviceId,
      type: { in: ['ping.offline', 'cloud.offline'] },
      occurredAt: { lte: new Date(item.at), gte: new Date(new Date(item.at).getTime() - 60 * MINUTE_MS) },
    },
    orderBy: { occurredAt: 'desc' },
    select: { occurredAt: true },
  });
  return event?.occurredAt || new Date(item.at);
}

/** Other devices that went offline or restarted within 5 minutes of it. */
async function elsewhere(prisma, item) {
  const at = (await troubleStart(prisma, item)).getTime();
  const rows = await prisma.deviceEvent.findMany({
    where: {
      ...(item.deviceId && { deviceId: { not: item.deviceId } }),
      occurredAt: { gte: new Date(at - ELSEWHERE_MS), lte: new Date(at + ELSEWHERE_MS) },
      OR: [
        { type: 'device.restarted' },
        { type: { in: ['ping.offline', 'cloud.offline'] }, NOT: { data: { path: ['previous'], equals: Prisma.AnyNull } } },
      ],
    },
    orderBy: { occurredAt: 'asc' },
    take: 500,
    select: { type: true, occurredAt: true, device: { select: STATUS_SELECT } },
  });
  const byDevice = new Map();
  for (const r of rows) if (r.device && !byDevice.has(r.device.id)) byDevice.set(r.device.id, { ...deviceRef(r.device), type: r.type, at: r.occurredAt });
  const devices = [...byDevice.values()];
  return { minutes: ELSEWHERE_MS / MINUTE_MS, total: devices.length, devices: devices.slice(0, LIMITS.elsewhere) };
}

function openAlerts(prisma, item) {
  return prisma.alert.findMany({
    where: { deviceId: item.deviceId, status: { not: 'resolved' }, ...(item.alertId && { id: { not: item.alertId } }) },
    orderBy: { firstSeenAt: 'desc' },
    take: LIMITS.alerts,
    select: { id: true, rule: true, severity: true, status: true, title: true, port: true, firstSeenAt: true },
  });
}

// --- Blocks a guide asks for ------------------------------------------------

/** What Port Identity knows of one port, cut to what the panel shows. */
async function portFacts(deviceId, name) {
  const view = await portView.getPorts(deviceId, { port: name });
  const port = view.ports[0];
  if (!port) return null;
  const known = port.linkUp !== null || port.clients.length > 0 || port.neighbors.length > 0 || Boolean(port.note) || Boolean(port.vlan);
  return {
    known,
    readAt: view.lastSuccessAt,
    port: port.port,
    label: port.label,
    description: port.description,
    linkUp: port.linkUp,
    uplink: port.uplink,
    poe: port.poe,
    stp: port.stp,
    vlan: port.vlan,
    note: port.note && { label: port.note.label, location: port.note.location, owner: port.note.owner, notes: port.note.notes },
    expected: port.expected,
    neighbors: port.neighbors.map((n) => ({ name: n.device?.name || n.sysName || n.mac, port: n.portId, device: n.device })),
    clientCount: port.clients.filter((c) => c.state !== 'gone').length,
    clients: port.clients.slice(0, LIMITS.clients).map((c) => ({
      mac: c.mac, ip: c.ip, hostname: c.hostname, vendor: c.vendor, vlan: c.vlan, state: c.state, lastSeen: c.lastSeen, goneAt: c.goneAt, watched: c.watched,
    })),
  };
}

/** The ports of its own device an item names (at most 3). */
function itemPorts(item) {
  if (item.port) return [item.port];
  if (item.kind === 'cloud-alarm') return [...alarmPorts(item)].slice(0, LIMITS.ports);
  return [];
}

async function portBlock(prisma, { item }, device) {
  if (!device || device.type === WATCHED_TYPE) return null;
  const ports = await Promise.all(itemPorts(item).map((p) => portFacts(device.id, p)));
  return ports.filter(Boolean).length ? ports.filter(Boolean) : null;
}

/**
 * Where the device is plugged in, as last seen: the switch port the alarm
 * itself names (Mist, for an offline AP), else the neighbors that see it over
 * LLDP/CDP, else Port Identity's sighting of its MAC. A switch has several
 * neighbors and none of them is singled out as "upstream".
 * @returns {Promise<{ total: number, links: object[] }|null>}
 */
async function connectionBlock(prisma, { item }, device) {
  if (!device) return null;
  let found = [];
  const named = item.data?.connectedTo;
  if (named?.mac && named.port) {
    const all = await prisma.device.findMany({ where: { macAddress: { not: null }, type: { not: WATCHED_TYPE } }, select: { ...STATUS_SELECT, macAddress: true } });
    const upstream = all.find((d) => normalizeMac(d.macAddress) === normalizeMac(named.mac)) || null;
    found = [{ source: 'alarm', switchName: upstream?.name || named.name, device: upstream, port: named.port, lastSeen: item.at }];
  }
  if (!found.length) {
    const own = await prisma.deviceTopologyState.findUnique({ where: { deviceId: device.id }, select: { chassisId: true } });
    const macs = [...new Set([device.macAddress, own?.chassisId].map(normalizeMac).filter(Boolean))];
    const rows = macs.length ? await prisma.deviceLink.findMany({
      where: { remoteMac: { in: macs }, deviceId: { not: device.id } },
      orderBy: { lastSeen: 'desc' },
      select: { localPort: true, lastSeen: true, source: true, active: true, device: { select: STATUS_SELECT } },
    }) : [];
    // Links the last collection still saw; when there are none (it is offline), the newest it had.
    const active = rows.filter((r) => r.active);
    found = (active.length ? active : rows.slice(0, 1))
      .map((r) => ({ source: r.source, switchName: r.device.name, device: r.device, port: r.localPort, lastSeen: r.lastSeen }));
  }
  if (!found.length) {
    const seen = await watchedDevices.connectedTo(device);
    if (seen?.deviceId) {
      const upstream = await prisma.device.findUnique({ where: { id: seen.deviceId }, select: STATUS_SELECT });
      found = [{ source: 'port-identity', switchName: upstream?.name || seen.deviceName, device: upstream, port: seen.portLabel || seen.port, lastSeen: seen.goneAt || seen.lastSeen }];
    }
  }
  if (!found.length) return null;
  const links = await Promise.all(found.slice(0, LIMITS.ports).map(async (link) => {
    const facts = link.device ? await portFacts(link.device.id, link.port).catch(() => null) : null;
    return { ...link, device: deviceRef(link.device), facts: facts?.known ? facts : null };
  }));
  return { total: found.length, links };
}

const BACKUP_REF = { id: true, createdAt: true, trigger: true };

/** The config change this is, or the last one in the week before it, with the backup it differs from. */
async function configBlock(prisma, { item }, device) {
  const deviceId = item.deviceId || device?.id;
  if (!deviceId) return null;
  const isEvent = item.kind === 'config';
  const at = new Date(item.at).getTime();
  const change = isEvent
    ? { id: item.backupId, createdAt: item.at, trigger: item.trigger }
    : await prisma.configBackup.findFirst({
      where: { deviceId, status: 'success', hasChanges: true, createdAt: { gte: new Date(at - CONFIG_BEFORE_MS), lte: new Date(at + NEARBY_MS) } },
      orderBy: { createdAt: 'desc' },
      select: BACKUP_REF,
    });
  if (!change) return { change: null, days: CONFIG_BEFORE_MS / DAY_MS };
  const previous = await prisma.configBackup.findFirst({
    where: { deviceId, status: 'success', createdAt: { lt: change.createdAt } },
    orderBy: { createdAt: 'desc' },
    select: BACKUP_REF,
  });
  // A first capture has nothing to differ from: not a change.
  if (!previous && !isEvent) return { change: null, days: CONFIG_BEFORE_MS / DAY_MS };
  return { change, previous, isEvent, days: CONFIG_BEFORE_MS / DAY_MS };
}

async function backupBlock(prisma, { item }) {
  if (!item.deviceId) return null;
  const last = (status) => prisma.configBackup.findFirst({
    where: { deviceId: item.deviceId, status }, orderBy: { createdAt: 'desc' }, select: { id: true, createdAt: true, error: true },
  });
  const [success, failed] = await Promise.all([last('success'), last('failed')]);
  if (!success && !failed) return null;
  return {
    lastSuccessAt: success?.createdAt || null,
    // Only a failure since the last good one still matters.
    failed: failed && (!success || failed.createdAt > success.createdAt) ? { at: failed.createdAt, error: failed.error } : null,
  };
}

async function checksBlock(prisma, { item }) {
  const checkId = item.checkId || item.data?.checkId;
  const where = item.deviceId ? { deviceId: item.deviceId } : checkId && { id: checkId };
  if (!where) return null;
  const rows = await prisma.serviceCheck.findMany({
    where,
    orderBy: { name: 'asc' },
    select: { id: true, name: true, type: true, status: true, lastResult: true, lastCheckedAt: true, lastLatencyMs: true },
  });
  return rows.length ? rows.map((r) => ({ ...r, isSubject: r.id === checkId })) : null;
}

async function integrationBlock(prisma, { row, item }, device) {
  const id = item.data?.integrationId || row.integrationId || device?.cloudIntegrationId;
  if (!id) return null;
  const [integration, sync] = await Promise.all([
    prisma.cloudIntegration.findUnique({ where: { id }, select: { id: true, name: true, provider: true, isActive: true } }),
    prisma.cloudStatusCheck.findUnique({
      where: { integrationId: id },
      select: { syncedAt: true, syncStatus: true, syncError: true, syncSucceededAt: true },
    }),
  ]);
  return integration && { ...integration, ...sync };
}

const BLOCK_READERS = {
  port: portBlock,
  connection: connectionBlock,
  elsewhere: (prisma, { item }) => elsewhere(prisma, item),
  config: configBlock,
  backup: backupBlock,
  checks: checksBlock,
  integration: integrationBlock,
};

/** A block that fails is left out: the panel is worth opening without it. */
async function attempt(name, fn) {
  try {
    return await fn();
  } catch (error) {
    logger.warn(`Activity detail: could not read ${name}: ${error.message}`);
    return null;
  }
}

/**
 * @param {string} id - a feed item id
 * @returns {Promise<object|null>} { item, alert, device, current, guide, repeats, nearby, openAlerts, blocks }, or null when there is no such item
 */
async function detail(id) {
  const parsed = parseActivityId(id);
  if (!parsed) return null;
  const prisma = getPrisma();
  const loaded = await load(prisma, parsed);
  if (!loaded) return null;
  const { deviceName, ...item } = loaded.item;
  const row = item.deviceId ? await prisma.device.findUnique({ where: { id: item.deviceId }, select: DEVICE_SELECT }) : null;
  const [fresh] = row ? await deviceService.withCloudChecks([row]) : [null];
  const device = fresh && { ...fresh, status: effectiveStatus(fresh) };
  const guide = guideFor(item);
  const ctx = { ...loaded, item };

  const [current, again, near, alerts, ...blocks] = await Promise.all([
    attempt('its current state', () => currentState(prisma, ctx)),
    attempt('repeats', () => repeats(prisma, ctx)),
    device ? attempt('events around it', () => nearby(item)) : null,
    device ? attempt('open alerts', () => openAlerts(prisma, item)) : null,
    ...guide.blocks.map((name) => attempt(`the ${name} block`, () => BLOCK_READERS[name](prisma, ctx, device))),
  ]);

  return {
    item: {
      ...item,
      device: device
        ? { id: device.id, name: device.name, type: device.type, vendor: device.vendor, platform: device.platform }
        : (deviceName ? { id: item.deviceId, name: deviceName, deleted: true } : null),
    },
    alert: loaded.alert || null,
    device,
    current,
    guide,
    repeats: again,
    nearby: near,
    openAlerts: alerts || [],
    blocks: Object.fromEntries(guide.blocks.map((name, i) => [name, blocks[i]]).filter(([, value]) => value)),
  };
}

module.exports = { detail, stateFamily, LIMITS };
