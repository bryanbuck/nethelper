/**
 * Inventory tools: what devices exist, their status, alerts. Data class
 * `inventory`, every role.
 */
const { getPrisma } = require('../../../config/database');
const { effectiveStatus, statusWhere } = require('../../../utils/device-status');
const { defineTool } = require('./registry');
const {
  DEVICE_ARG, DEVICE_SELECT, limitArg, compactDevice, deviceRef, resolveDevice, alertText,
} = require('./helpers');

const STATUSES = ['online', 'offline', 'warning', 'unknown'];
const DEVICE_TYPES = ['access_point', 'switch', 'gateway', 'controller', 'other', 'endpoint'];
const VENDORS = ['aruba', 'juniper', 'cisco', 'other'];
const UNRESOLVED = { not: 'resolved' };

const tally = (rows, key) => rows.reduce((acc, row) => {
  const value = key(row) ?? 'unknown';
  acc[value] = (acc[value] || 0) + 1;
  return acc;
}, {});

/** Alerts in scope: a scoped caller sees only alerts on its devices. */
const alertScope = (scope) => (scope.all ? {} : scope.whereVia('device'));

defineTool({
  name: 'fleet_summary',
  title: 'Fleet summary',
  description: 'Counts of the devices NetHelper knows: network gear and watched devices by status, '
    + 'network gear by type, vendor and platform, and unresolved alerts by severity. Start here for "how is the network?".',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: { type: 'object', properties: {} },
  async run(args, { scope }) {
    const prisma = getPrisma();
    const [devices, alerts] = await Promise.all([
      prisma.device.findMany({
        where: scope.where,
        select: { type: true, vendor: true, platform: true, pingStatus: true, checkStatus: true, cloudStatus: true, managementMode: true, offlineAckedAt: true },
      }),
      prisma.alert.groupBy({ by: ['severity'], where: { status: UNRESOLVED, ...alertScope(scope) }, _count: { _all: true } }),
    ]);
    const network = devices.filter((d) => d.type !== 'endpoint');
    const watched = devices.filter((d) => d.type === 'endpoint');
    const byStatus = (rows) => ({ total: rows.length, ...tally(rows, effectiveStatus) });
    return {
      network: {
        ...byStatus(network),
        offlineAcknowledged: network.filter((d) => d.offlineAckedAt).length,
        byType: tally(network, (d) => d.type),
        byVendor: tally(network, (d) => d.vendor),
        byPlatform: tally(network, (d) => d.platform),
        cloudManaged: network.filter((d) => d.managementMode === 'cloud').length,
      },
      watched: byStatus(watched),
      openAlerts: Object.fromEntries(alerts.map((a) => [a.severity, a._count._all])),
      scope: scope.all ? 'every device' : 'some device groups',
    };
  },
});

defineTool({
  name: 'find_devices',
  title: 'Find devices',
  description: 'Search the inventory. Matches part of a name, IP, serial, model, location or MAC, '
    + 'and filters by status, type, vendor, platform or device group. Watched devices (printers, servers, IoT; ping only) have type endpoint.',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: 128, description: 'Text to look for in name, IP, serial, model, location or MAC' },
      status: { type: 'string', enum: STATUSES, description: 'Only devices with this status (unknown = nothing has observed it: not pinged, and no cloud)' },
      type: { type: 'string', enum: DEVICE_TYPES, description: 'Only this device type' },
      vendor: { type: 'string', enum: VENDORS, description: 'Only this vendor' },
      platform: { type: 'string', maxLength: 32, description: 'Only this platform, e.g. aos-cx, aos-s, junos, ios-xe, meraki' },
      group: { type: 'string', maxLength: 128, description: 'Only devices in the device group with this name' },
      limit: limitArg(25, 100),
    },
  },
  async run({ query, status, type, vendor, platform, group, limit }, { scope }) {
    const and = [scope.where];
    if (status) and.push(statusWhere(status));
    if (type) and.push({ type });
    if (vendor) and.push({ vendor });
    if (platform) and.push({ platform });
    if (group) and.push({ deviceGroups: { some: { name: { equals: group, mode: 'insensitive' } } } });
    if (query) {
      const contains = { contains: query, mode: 'insensitive' };
      and.push({ OR: ['name', 'ipAddress', 'serial', 'model', 'location', 'macAddress'].map((f) => ({ [f]: contains })) });
    }
    const where = { AND: and };
    const prisma = getPrisma();
    const [rows, total] = await Promise.all([
      prisma.device.findMany({ where, select: DEVICE_SELECT, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: limit }),
      prisma.device.count({ where }),
    ]);
    return { total, devices: rows.map(compactDevice), truncated: total > rows.length };
  },
});

defineTool({
  name: 'get_device',
  title: 'Get device',
  description: 'One device: status (ping and cloud), platform, firmware, address, groups, its unresolved alerts '
    + 'and its last configuration backup.',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: { type: 'object', properties: { device: DEVICE_ARG }, required: ['device'] },
  async run({ device }, { scope }) {
    const row = await resolveDevice(device, scope);
    const prisma = getPrisma();
    const [alerts, backup] = await Promise.all([
      prisma.alert.findMany({
        where: { deviceId: row.id, status: UNRESOLVED },
        orderBy: { lastSeenAt: 'desc' },
        take: 10,
        select: { rule: true, severity: true, status: true, title: true, port: true, firstSeenAt: true },
      }),
      prisma.configBackup.findFirst({
        where: { deviceId: row.id, status: { in: ['success', 'failed'] } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, createdAt: true, hasChanges: true, error: true },
      }),
    ]);
    return {
      device: compactDevice(row),
      openAlerts: alerts,
      lastConfigBackup: backup
        ? { id: backup.id, at: backup.createdAt, status: backup.status, changed: backup.hasChanges ?? null, ...(backup.status === 'failed' && { error: backup.error }) }
        : null,
    };
  },
});

defineTool({
  name: 'list_alerts',
  title: 'List alerts',
  description: 'NetHelper alerts, newest activity first: conditions it detected itself (device offline, PoE fault, '
    + 'spanning tree holding a port, backups failing, ...). Unresolved ones by default; `id` fetches one alert whatever its status.',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', maxLength: 64, description: 'One alert by its id (ignores status)' },
      status: { type: 'string', enum: ['active', 'resolved', 'all'], default: 'active', description: 'active = open or acknowledged (default)' },
      severity: { type: 'string', enum: ['critical', 'warning', 'info'], description: 'Only this severity' },
      device: { ...DEVICE_ARG, description: 'Only alerts on this device (id, name, IP, serial or MAC)' },
      limit: limitArg(25, 100),
    },
  },
  async run({
    id, status, severity, device, limit,
  }, { scope, access }) {
    const where = { ...alertScope(scope) };
    if (id) where.id = id;
    else if (status === 'active') where.status = UNRESOLVED;
    else if (status === 'resolved') where.status = 'resolved';
    if (severity) where.severity = severity;
    if (device) where.deviceId = (await resolveDevice(device, scope, { select: { id: true, name: true, ipAddress: true } })).id;
    const prisma = getPrisma();
    const [rows, total] = await Promise.all([
      prisma.alert.findMany({
        where,
        orderBy: { lastSeenAt: 'desc' },
        take: limit,
        include: { device: { select: { id: true, name: true } } },
      }),
      prisma.alert.count({ where }),
    ]);
    return {
      total,
      alerts: rows.map((a) => ({
        id: a.id,
        rule: a.rule,
        severity: a.severity,
        status: a.status,
        ...alertText(a, { access, scope }),
        device: deviceRef(a.device),
        port: a.port || null,
        occurrences: a.occurrences,
        firstSeen: a.firstSeenAt,
        lastSeen: a.lastSeenAt,
        resolvedAt: a.resolvedAt || null,
      })),
      truncated: total > rows.length,
    };
  },
});
