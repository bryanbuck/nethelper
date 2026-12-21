/**
 * GET /metrics/inventory (ROADMAP item 27, phase B): the device inventory as
 * a JSON array, for Zabbix low-level discovery (host prototypes picking a
 * template from vendor/platform, groups from NetHelper's groups and site) and
 * any other tool that wants the list of hosts. Pull only: NetHelper stores no
 * credential of the tool that reads it.
 *
 * One object per device in the token's scope, plain values only (the shape is
 * documented in docs/METRICS.md). A missing text value is "" rather than null:
 * Zabbix LLD macros take a string, and a JSONPath to null leaves the macro
 * unresolved. Nothing per client, port or MAC table; no credential, no config.
 */
const { getPrisma } = require('../../config/database');
const { effectiveStatus } = require('../../utils/device-status');
const metricsService = require('./metrics.service');

const CLASSES = ['network', 'watched'];

const text = (value) => (value === null || value === undefined ? '' : String(value));

const classWhere = (cls) => {
  if (cls === 'watched') return { type: 'endpoint' };
  if (cls === 'network') return { type: { not: 'endpoint' } };
  return {};
};

function entry(device) {
  const watched = device.type === 'endpoint';
  const groups = device.deviceGroups.map((g) => g.name).sort((a, b) => a.localeCompare(b));
  return {
    id: device.id,
    name: device.name,
    ip: text(device.ipAddress),
    class: watched ? 'watched' : 'network',
    type: device.type,
    category: text(device.category),
    vendor: text(device.vendor),
    platform: text(device.platform),
    model: text(device.model),
    serial: text(device.serial),
    mac: text(device.macAddress),
    firmware: text(device.firmwareVersion),
    location: text(device.location),
    managementMode: text(device.managementMode),
    cloud: text(device.cloudIntegration?.provider),
    cloudName: text(device.cloudIntegration?.name),
    groups,
    // the first group by name, for a Zabbix host group prototype (one macro)
    group: groups[0] || '',
    status: effectiveStatus(device),
    pingEnabled: device.pingEnabled !== false,
  };
}

async function build(access, cls, { resolveScope } = {}) {
  const resolve = resolveScope || require('../ai/tools/registry').resolveScope; // eslint-disable-line global-require
  const scope = await resolve(access.deviceScope);
  const devices = await getPrisma().device.findMany({
    where: { AND: [metricsService.scopedDevices(scope), classWhere(cls)] },
    select: {
      id: true,
      name: true,
      ipAddress: true,
      type: true,
      category: true,
      vendor: true,
      platform: true,
      model: true,
      serial: true,
      macAddress: true,
      firmwareVersion: true,
      location: true,
      managementMode: true,
      pingEnabled: true,
      pingStatus: true, checkStatus: true,
      cloudStatus: true,
      cloudIntegration: { select: { provider: true, name: true } },
      deviceGroups: { select: { name: true } },
    },
    orderBy: { name: 'asc' },
  });
  return devices.map(entry);
}

/**
 * @param {{ role, deviceScope }} access
 * @param {{ class?: 'network'|'watched' }} [options]
 * @returns {Promise<Object[]>}
 */
async function inventory(access, options = {}, deps) {
  const cls = CLASSES.includes(options.class) ? options.class : null;
  return metricsService.cached(`inventory:${cls || 'all'}`, access, () => build(access, cls, deps));
}

module.exports = { inventory, CLASSES };
