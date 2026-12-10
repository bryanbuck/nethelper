/**
 * Shared pieces for AI tools: finding a device the way a person names it,
 * inside the caller's scope, and the compact shapes tools return. Compact on
 * purpose: a model pays for every token, and the full Device row carries
 * metadata it can't use.
 */
const { getPrisma } = require('../../../config/database');
const { effectiveStatus } = require('../../../utils/device-status');
const { normalizeMac, macVariants } = require('../../../utils/device-key');
const { ToolError } = require('./registry');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CANDIDATES = 8;

/** The `device` argument every device tool takes. */
const DEVICE_ARG = {
  type: 'string',
  minLength: 1,
  maxLength: 128,
  description: 'The device: its NetHelper id, name, IP address, serial or MAC address',
};

/** A `limit` argument. */
const limitArg = (dflt, max) => ({
  type: 'integer', minimum: 1, maximum: max, default: dflt,
  description: `How many to return (default ${dflt}, at most ${max})`,
});

const DEVICE_SELECT = {
  id: true,
  name: true,
  type: true,
  category: true,
  vendor: true,
  platform: true,
  model: true,
  serial: true,
  ipAddress: true,
  macAddress: true,
  location: true,
  managementMode: true,
  firmwareVersion: true,
  pingStatus: true,
  cloudStatus: true,
  lastSeen: true,
  offlineAckedAt: true,
  cloudIntegration: { select: { name: true, provider: true } },
  deviceGroups: { select: { name: true } },
};

/** A device as tools return it. */
function compactDevice(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    ...(row.category && { category: row.category }),
    vendor: row.vendor,
    platform: row.platform || null,
    model: row.model || null,
    status: effectiveStatus(row),
    ...(row.offlineAckedAt && { offlineAcknowledged: true }),
    ping: row.pingStatus || null,
    cloud: row.cloudIntegration
      ? { status: row.cloudStatus || null, integration: row.cloudIntegration.name, provider: row.cloudIntegration.provider }
      : null,
    management: row.managementMode,
    ip: row.ipAddress || null,
    mac: row.macAddress || null,
    serial: row.serial || null,
    location: row.location || null,
    firmware: row.firmwareVersion || null,
    lastSeen: row.lastSeen || null,
    groups: (row.deviceGroups || []).map((g) => g.name),
  };
}

/** A one-line reference to a device inside another result. */
const deviceRef = (row) => (row ? { id: row.id, name: row.name } : null);

/**
 * Find the device a person or model named, within the scope.
 * @throws {ToolError} NOT_FOUND, or AMBIGUOUS listing the candidates
 */
async function resolveDevice(ref, scope, { select = DEVICE_SELECT } = {}) {
  const text = String(ref || '').trim();
  const prisma = getPrisma();
  const or = [];
  if (UUID.test(text)) or.push({ id: text });
  or.push({ name: { equals: text, mode: 'insensitive' } });
  or.push({ ipAddress: text });
  or.push({ serial: { equals: text, mode: 'insensitive' } });
  if (normalizeMac(text)) {
    for (const variant of macVariants(text)) or.push({ macAddress: { equals: variant, mode: 'insensitive' } });
  }

  const rows = await prisma.device.findMany({
    where: { AND: [scope.where, { OR: or }] },
    select,
    take: MAX_CANDIDATES + 1,
  });
  if (!rows.length) {
    throw new ToolError('NOT_FOUND', `No device matches "${text}". Use find_devices to search by part of a name.`);
  }
  if (rows.length > 1) {
    const exactId = rows.find((r) => r.id === text);
    if (exactId) return exactId;
    const list = rows.slice(0, MAX_CANDIDATES).map((r) => `${r.name} (${r.id}${r.ipAddress ? `, ${r.ipAddress}` : ''})`).join('; ');
    throw new ToolError('AMBIGUOUS', `"${text}" matches more than one device: ${list}. Name it by id.`);
  }
  return rows[0];
}

/** At most `limit` items, saying whether more were left out. */
function capped(items, limit) {
  return { items: items.slice(0, limit), truncated: items.length > limit };
}

module.exports = { DEVICE_ARG, DEVICE_SELECT, limitArg, compactDevice, deviceRef, resolveDevice, capped };
