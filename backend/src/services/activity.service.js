/**
 * The Activity feed: what happened to the managed devices lately, newest
 * first, across the whole fleet. Read-only; built from rows other services
 * already write:
 *
 * - DeviceEvent: status changes (ping./cloud.), restarts, and, only when
 *   asked for, port/PoE/live-monitor changes (raw and chatty).
 * - ConfigBackup: successful backups that found a change. A device's first
 *   capture also has hasChanges set and is left out (nothing changed).
 * - ConfigBaseline: a backup approved as its device's baseline (category
 *   `config`). Drift itself shows as its alert.
 * - Alert: opened and resolved, for rules about one device. The ping and
 *   cloud offline rules are left out: their status events already say it.
 * - CheckEvent: service check status changes (category `check`, off by
 *   default); a check's first result after it is added or edited is a
 *   starting point and left out, and so is the reset an edit records. Its
 *   alerts (check.failed, check.cert-expiring) are left out of `alert`.
 * - CloudAlarm: alarms the clouds raised (services/cloud-alarm.service.js),
 *   and when stateful ones cleared. One the mirror couldn't tie to a device
 *   is about its site (`siteName`, `device` null).
 *
 * Noise control: a device's first ping/cloud state (data.previous unset) is
 * a starting point for its History lanes, not news, and is left out. Changes
 * of one kind on one device/port, or one cloud alarm on one device/site,
 * within FLAP_WINDOW_MS of each other are folded into one item with a count.
 *
 * Filters: device, vendor, watched category and device group narrow the
 * devices (together: a device must match all of them). `q` matches the
 * device's name or IP address and the item's own stored words (port, alert
 * title and message, alarm name, summary and site, check name and result).
 *
 * Paging: `before` (ISO) returns items strictly older; the response's
 * `nextBefore` continues it.
 */

const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../config/database');
const { CLOUD_PROVIDERS } = require('../constants/vendors');
const {
  ACTIVITY_CATEGORIES: CATEGORIES, DEFAULT_ACTIVITY_CATEGORIES: DEFAULT_CATEGORIES,
} = require('../constants/activity');
const { WATCHED_TYPE, WATCHED_OFFLINE_RULE } = require('../constants/watched-devices');
const { CHECK_FAILED_RULE, CERT_EXPIRING_RULE } = require('../constants/checks');
const FEED_EXCLUDED_ALERT_RULES = ['device.offline', 'device.cloud-offline', WATCHED_OFFLINE_RULE, CHECK_FAILED_RULE, CERT_EXPIRING_RULE];
const FLAP_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

class ActivityError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

const STATUS_WHERE = {
  AND: [
    { OR: [{ type: { startsWith: 'ping.' } }, { type: { startsWith: 'cloud.' } }] },
    { NOT: { data: { path: ['previous'], equals: Prisma.AnyNull } } },
  ],
};

// A watched device's ping changes, address changes and port moves are their own category.
const WATCHED_EVENT_TYPES = ['address.changed', 'connection.moved'];
const WATCHED_WHERE = {
  AND: [
    { device: { type: WATCHED_TYPE } },
    { OR: [{ type: { startsWith: 'ping.' } }, { type: { in: WATCHED_EVENT_TYPES } }] },
    { NOT: { data: { path: ['previous'], equals: Prisma.AnyNull } } },
  ],
};

const EVENT_WHERE = {
  status: { AND: [STATUS_WHERE, { device: { type: { not: WATCHED_TYPE } } }] },
  watched: WATCHED_WHERE,
  restart: { type: 'device.restarted' },
  port: { OR: [{ type: { startsWith: 'port.' } }, { type: { startsWith: 'monitor.' } }] },
};

function categoryOf(type, deviceType) {
  if (type === 'device.restarted') return 'restart';
  if (WATCHED_EVENT_TYPES.includes(type)) return 'watched';
  if (type.startsWith('ping.') || type.startsWith('cloud.')) return deviceType === WATCHED_TYPE ? 'watched' : 'status';
  return 'port';
}

// Changes that fold into one item when they repeat: same device, port, and
// family (ping, cloud, monitor, port.link, port.poe, port.admin); or the
// same cloud alarm raised (or cleared) on the same device or site.
function flapKey(item) {
  if (item.kind === 'cloud-alarm') {
    return `alarm|${item.deviceId || `site:${item.siteName || ''}`}|${item.provider}|${item.name}|${item.type}`;
  }
  if (item.kind === 'check') return `check|${item.checkId}`;
  if (item.kind !== 'event' || item.category === 'restart') return null;
  const parts = item.type.split('.');
  const family = parts[0] === 'port' ? `${parts[0]}.${parts[1]}` : parts[0];
  return `${item.deviceId}|${item.port || ''}|${family}`;
}

/**
 * Fold repeats (items sorted newest first). A folded item keeps its newest
 * member's fields and adds `count` and `since` (the oldest member's time).
 */
function collapse(items, windowMs = FLAP_WINDOW_MS) {
  const open = new Map();
  const out = [];
  for (const item of items) {
    const key = flapKey(item);
    const group = key && open.get(key);
    if (group && new Date(group.since) - new Date(item.at) <= windowMs) {
      group.count += 1;
      group.since = item.at;
      continue;
    }
    const entry = { ...item };
    if (key) {
      entry.count = 1;
      entry.since = item.at;
      open.set(key, entry);
    }
    out.push(entry);
  }
  for (const entry of out) {
    if (entry.count === 1) {
      delete entry.count;
      delete entry.since;
    }
  }
  return out;
}

function parseOptions({
  categories, deviceId, vendor, watchedCategory, groupId, q, deviceIds, before, limit,
} = {}) {
  // A watched-device category only matches watched devices, whose changes
  // are the `watched` category: the default set gains it.
  const cats = categories?.length ? categories
    : (watchedCategory ? [...new Set([...DEFAULT_CATEGORIES, 'watched'])] : DEFAULT_CATEGORIES);
  const unknown = cats.filter((c) => !CATEGORIES.includes(c));
  if (unknown.length) throw new ActivityError(`Unknown categories: ${unknown.join(', ')}`);
  let beforeDate = null;
  if (before) {
    beforeDate = new Date(before);
    if (Number.isNaN(beforeDate.getTime())) throw new ActivityError('before must be an ISO timestamp');
  }
  const n = Number(limit) || DEFAULT_LIMIT;
  return {
    categories: cats,
    deviceId: deviceId || null,
    vendor: vendor || null,
    watchedCategory: watchedCategory || null,
    groupId: groupId || null,
    q: String(q || '').trim() || null,
    // Only these devices (an AI caller's device scope); site-level cloud alarms are left out.
    deviceIds: Array.isArray(deviceIds) ? deviceIds : null,
    before: beforeDate,
    limit: Math.min(Math.max(n, 1), MAX_LIMIT),
  };
}

// What the feed reads of each source, and how a row becomes an item. Shared
// with the detail panel (event-detail.service.js), so both say the same.
const SELECT = {
  event: {
    id: true, deviceId: true, type: true, port: true, data: true, source: true, occurredAt: true,
    device: { select: { type: true } },
  },
  backup: { id: true, deviceId: true, deviceName: true, trigger: true, createdAt: true, warning: true },
  baseline: { id: true, deviceId: true, backupId: true, backupAt: true, note: true, acceptedAt: true, acceptedByName: true },
  alert: {
    id: true, rule: true, severity: true, status: true, deviceId: true, port: true,
    title: true, message: true, firstSeenAt: true, resolvedAt: true, resolvedBy: true,
  },
  check: {
    id: true, checkId: true, deviceId: true, status: true, previous: true, message: true, occurredAt: true,
    check: { select: { name: true, type: true } },
  },
  'cloud-alarm': {
    id: true, provider: true, type: true, name: true, category: true, severity: true, stateful: true, status: true,
    deviceId: true, siteName: true, summary: true, count: true, raisedAt: true, clearedAt: true, clearedReason: true, data: true,
  },
};

const eventItem = (e) => ({
  id: `event:${e.id}`,
  kind: 'event',
  category: categoryOf(e.type, e.device?.type),
  type: e.type,
  at: e.occurredAt,
  deviceId: e.deviceId,
  port: e.port,
  source: e.source,
  data: e.data || {},
});

const configItem = (b) => ({
  id: `backup:${b.id}`,
  kind: 'config',
  category: 'config',
  type: 'config.changed',
  at: b.createdAt,
  deviceId: b.deviceId,
  deviceName: b.deviceName,
  backupId: b.id,
  trigger: b.trigger,
  ...(b.warning && { warning: b.warning }),
});

const baselineItem = (b) => ({
  id: `baseline:${b.id}`,
  kind: 'baseline',
  category: 'config',
  type: 'config.baseline-accepted',
  at: b.acceptedAt,
  deviceId: b.deviceId,
  backupId: b.backupId,
  backupAt: b.backupAt,
  acceptedBy: b.acceptedByName,
  note: b.note,
});

/** @param {'opened'|'resolved'} phase */
const alertItem = (a, phase) => ({
  id: `alert:${a.id}:${phase}`,
  kind: 'alert',
  category: 'alert',
  type: `alert.${phase}`,
  at: phase === 'opened' ? a.firstSeenAt : a.resolvedAt,
  deviceId: a.deviceId,
  port: a.port,
  alertId: a.id,
  rule: a.rule,
  severity: a.severity,
  title: a.title,
  message: a.message,
  status: a.status,
  ...(phase === 'resolved' && { resolvedBy: a.resolvedBy }),
});

const checkItem = (e) => ({
  id: `check:${e.id}`,
  kind: 'check',
  category: 'check',
  type: `check.${e.status}`,
  at: e.occurredAt,
  deviceId: e.deviceId,
  checkId: e.checkId,
  checkName: e.check?.name || null,
  checkType: e.check?.type || null,
  status: e.status,
  previous: e.previous,
  message: e.message,
});

/** @param {'raised'|'cleared'} phase */
const cloudAlarmItem = (a, phase) => ({
  id: `cloud-alarm:${a.id}:${phase}`,
  kind: 'cloud-alarm',
  category: 'cloud-alarm',
  type: `cloud-alarm.${phase}`,
  at: phase === 'raised' ? a.raisedAt : a.clearedAt,
  deviceId: a.deviceId,
  siteName: a.siteName,
  alarmId: a.id,
  provider: a.provider,
  alarmType: a.type,
  name: a.name,
  alarmCategory: a.category,
  severity: a.severity,
  summary: a.summary,
  stateful: a.stateful,
  status: a.status,
  // Incidents the cloud folded into this one alarm (Mist), not our folding.
  incidents: a.count,
  ...(a.data?.ports && { ports: a.data.ports }),
  ...(phase === 'cleared' && { clearedReason: a.clearedReason }),
});

// Prisma passes LIKE's wildcards through; `AP_1` means just that here.
const contains = (text) => ({ contains: text.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' });

/**
 * The `q` condition for one source: about a device it names, or one of the
 * source's own fields. Under AND, so it adds to a source's other conditions.
 */
function textWhere(opts, fields) {
  if (!opts.q) return {};
  return { AND: [{ OR: [{ deviceId: { in: opts.textDeviceIds } }, ...fields(contains(opts.q))] }] };
}

async function eventItems(prisma, opts, deviceWhere, timeWhere) {
  const kinds = opts.categories.filter((c) => EVENT_WHERE[c]);
  if (!kinds.length) return { rows: [], full: false };
  const rows = await prisma.deviceEvent.findMany({
    where: {
      ...deviceWhere,
      ...(timeWhere && { occurredAt: timeWhere }),
      OR: kinds.map((c) => EVENT_WHERE[c]),
      ...textWhere(opts, (text) => [{ port: text }]),
    },
    orderBy: { occurredAt: 'desc' },
    take: opts.limit,
    select: SELECT.event,
  });
  return {
    full: rows.length === opts.limit,
    rows: rows.map(eventItem),
  };
}

async function configItems(prisma, opts, deviceWhere, timeWhere) {
  if (!opts.categories.includes('config')) return { rows: [], full: false };
  const rows = await prisma.configBackup.findMany({
    where: {
      ...deviceWhere,
      status: 'success',
      hasChanges: true,
      ...(timeWhere && { createdAt: timeWhere }),
      ...textWhere(opts, (text) => [{ deviceName: text }]),
    },
    orderBy: { createdAt: 'desc' },
    take: opts.limit,
    select: SELECT.backup,
  });
  if (!rows.length) return { rows: [], full: false };

  // Each device's first successful backup is a first capture, not a change.
  const firsts = await prisma.configBackup.groupBy({
    by: ['deviceId'],
    where: { deviceId: { in: [...new Set(rows.map((r) => r.deviceId))] }, status: 'success' },
    _min: { createdAt: true },
  });
  const firstAt = new Map(firsts.map((f) => [f.deviceId, new Date(f._min.createdAt).getTime()]));

  return {
    full: rows.length === opts.limit,
    rows: rows
      .filter((b) => firstAt.get(b.deviceId) !== new Date(b.createdAt).getTime())
      .map(configItem),
  };
}

async function baselineItems(prisma, opts, deviceWhere, timeWhere) {
  if (!opts.categories.includes('config')) return { rows: [], full: false };
  const rows = await prisma.configBaseline.findMany({
    where: {
      ...deviceWhere,
      ...(timeWhere && { acceptedAt: timeWhere }),
      ...textWhere(opts, (text) => [{ note: text }, { acceptedByName: text }]),
    },
    orderBy: { acceptedAt: 'desc' },
    take: opts.limit,
    select: SELECT.baseline,
  });
  return { full: rows.length === opts.limit, rows: rows.map(baselineItem) };
}

async function alertItems(prisma, opts, deviceWhere, timeWhere) {
  if (!opts.categories.includes('alert')) return { rows: [], full: false };
  const base = {
    ...(deviceWhere.deviceId ? deviceWhere : { deviceId: { not: null } }),
    rule: { notIn: FEED_EXCLUDED_ALERT_RULES },
    ...textWhere(opts, (text) => [{ title: text }, { message: text }, { port: text }]),
  };
  const select = SELECT.alert;
  const [opened, resolved] = await Promise.all([
    prisma.alert.findMany({
      where: { ...base, ...(timeWhere && { firstSeenAt: timeWhere }) },
      orderBy: { firstSeenAt: 'desc' },
      take: opts.limit,
      select,
    }),
    prisma.alert.findMany({
      // A merge resolves the duplicate's alerts as bookkeeping, not news.
      where: { ...base, resolvedAt: timeWhere || { not: null }, resolvedBy: { not: 'merge' } },
      orderBy: { resolvedAt: 'desc' },
      take: opts.limit,
      select,
    }),
  ]);
  return {
    full: opened.length === opts.limit || resolved.length === opts.limit,
    rows: [...opened.map((a) => alertItem(a, 'opened')), ...resolved.map((a) => alertItem(a, 'resolved'))],
  };
}

async function checkItems(prisma, opts, deviceWhere, timeWhere) {
  if (!opts.categories.includes('check')) return { rows: [], full: false };
  const rows = await prisma.checkEvent.findMany({
    where: {
      ...deviceWhere,
      ...(timeWhere && { occurredAt: timeWhere }),
      // First results and resets (an edit starts a check over) are not news.
      previous: { notIn: ['unknown'] },
      status: { not: 'unknown' },
      ...textWhere(opts, (text) => [{ check: { name: text } }, { message: text }]),
    },
    orderBy: { occurredAt: 'desc' },
    take: opts.limit,
    select: SELECT.check,
  });
  return {
    full: rows.length === opts.limit,
    rows: rows.map(checkItem),
  };
}

async function cloudAlarmItems(prisma, opts, alarmWhere, timeWhere) {
  if (!opts.categories.includes('cloud-alarm')) return { rows: [], full: false };
  const select = SELECT['cloud-alarm'];
  const base = { ...alarmWhere, ...textWhere(opts, (text) => [{ name: text }, { summary: text }, { siteName: text }]) };
  const [raised, cleared] = await Promise.all([
    prisma.cloudAlarm.findMany({
      where: { ...base, ...(timeWhere && { raisedAt: timeWhere }) },
      orderBy: { raisedAt: 'desc' },
      take: opts.limit,
      select,
    }),
    prisma.cloudAlarm.findMany({
      where: { ...base, stateful: true, clearedAt: timeWhere || { not: null } },
      orderBy: { clearedAt: 'desc' },
      take: opts.limit,
      select,
    }),
  ]);
  return {
    full: raised.length === opts.limit || cleared.length === opts.limit,
    rows: [...raised.map((a) => cloudAlarmItem(a, 'raised')), ...cleared.map((a) => cloudAlarmItem(a, 'cleared'))],
  };
}

/**
 * One page of the feed.
 * @param {{categories?: string[], deviceId?: string, vendor?: string, watchedCategory?: string, groupId?: string, q?: string, before?: string, limit?: number}} options
 * @returns {Promise<{items: object[], nextBefore: string|null, categories: string[]}>}
 */
async function list(options) {
  const opts = parseOptions(options);
  const prisma = getPrisma();

  let deviceWhere = {};
  let alarmWhere = {};
  if (opts.vendor || opts.watchedCategory || opts.groupId) {
    const where = {
      ...(opts.deviceId && { id: opts.deviceId }),
      ...(opts.vendor && { vendor: opts.vendor }),
      ...(opts.watchedCategory && { type: WATCHED_TYPE, category: opts.watchedCategory }),
      ...(opts.groupId && { deviceGroups: { some: { id: opts.groupId } } }),
    };
    const ids = await prisma.device.findMany({ where, select: { id: true } });
    deviceWhere = { deviceId: { in: ids.map((d) => d.id) } };
    if (opts.deviceId || opts.watchedCategory || opts.groupId) {
      // A site-level alarm is about no device, so it is in no group; watched
      // devices have no cloud.
      alarmWhere = deviceWhere;
    } else {
      // A site-level alarm belongs to the vendor of the cloud that raised it.
      const providers = Object.values(CLOUD_PROVIDERS).filter((p) => p.vendor === opts.vendor).map((p) => p.id);
      alarmWhere = { OR: [deviceWhere, { deviceId: null, provider: { in: providers } }] };
    }
  } else if (opts.deviceId) {
    deviceWhere = { deviceId: opts.deviceId };
    alarmWhere = deviceWhere;
  }
  if (opts.deviceIds) {
    const allowed = new Set(opts.deviceIds);
    const current = deviceWhere.deviceId;
    let ids = [...allowed];
    if (typeof current === 'string') ids = allowed.has(current) ? [current] : [];
    else if (current?.in) ids = current.in.filter((id) => allowed.has(id));
    deviceWhere = { deviceId: { in: ids } };
    alarmWhere = deviceWhere;
  }
  if (opts.q) {
    const text = contains(opts.q);
    const named = await prisma.device.findMany({ where: { OR: [{ name: text }, { ipAddress: text }] }, select: { id: true } });
    opts.textDeviceIds = named.map((d) => d.id);
  }
  const timeWhere = opts.before ? { lt: opts.before } : null;

  const sources = await Promise.all([
    eventItems(prisma, opts, deviceWhere, timeWhere),
    configItems(prisma, opts, deviceWhere, timeWhere),
    baselineItems(prisma, opts, deviceWhere, timeWhere),
    alertItems(prisma, opts, deviceWhere, timeWhere),
    cloudAlarmItems(prisma, opts, alarmWhere, timeWhere),
    checkItems(prisma, opts, deviceWhere, timeWhere),
  ]);
  const merged = sources.flatMap((s) => s.rows).sort((a, b) => new Date(b.at) - new Date(a.at));

  // Keep items sharing the last kept item's time together, so `before`
  // (strictly older) doesn't skip the rest of them on the next page.
  let page = merged.slice(0, opts.limit);
  if (merged.length > opts.limit) {
    const lastAt = new Date(page[page.length - 1].at).getTime();
    let end = opts.limit;
    while (end < merged.length && new Date(merged[end].at).getTime() === lastAt) end += 1;
    page = merged.slice(0, end);
  }
  const hasMore = merged.length > page.length || sources.some((s) => s.full);
  const nextBefore = hasMore && page.length ? new Date(page[page.length - 1].at).toISOString() : null;

  const ids = [...new Set(page.map((i) => i.deviceId).filter(Boolean))];
  const devices = ids.length
    ? await prisma.device.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, type: true, vendor: true, platform: true },
    })
    : [];
  const byId = new Map(devices.map((d) => [d.id, d]));
  const items = collapse(page).map(({ deviceName, ...item }) => ({
    ...item,
    // A config backup outlives its device; keep the name it had.
    device: byId.get(item.deviceId) || (deviceName ? { id: item.deviceId, name: deviceName, deleted: true } : null),
  }));

  return { items, nextBefore, categories: opts.categories };
}

module.exports = {
  list, collapse, parseOptions, ActivityError,
  SELECT, eventItem, configItem, baselineItem, alertItem, checkItem, cloudAlarmItem,
  CATEGORIES, DEFAULT_CATEGORIES, FEED_EXCLUDED_ALERT_RULES, FLAP_WINDOW_MS,
};
