/**
 * Aruba Central (New Central) site topology: GET
 * /network-monitoring/v1/topology/{site-id}, one call per site. Shapes checked
 * against a live tenant on 2026-10-19 (tests/fixtures/central-live/):
 *
 *   { links: [{ from, to, fromPortList: [{ name, lag }], toPortList, edgeType }],
 *     devices: [{ serial, name, type, status, mac, ipv4, model }] }
 *
 * Each link is listed once, by serial, with both ends' ports. Managed devices
 * are typed Switch / Access Point / Gateway; LLDP neighbors Central doesn't
 * manage are `Unmanaged`, under a made-up serial (`tpd_<mac>`) and often
 * named by their MAC. A gateway's WAN uplinks are links to `Internet` / `LTE`
 * pseudo-devices with no ports, named after the uplink, whose `status` is
 * Up / Down: those become the gateway's `wan` (topology/wan-snapshot.js), not
 * neighbors. Central computes the links (from LLDP), so the protocol is `cloud`.
 */

const { makeNeighbor } = require('../neighbor');
const { normalizeMac } = require('../../../utils/device-key');
const { makeWanSnapshot } = require('../wan-snapshot');

const MANAGED_CAPABILITIES = {
  Switch: ['bridge'],
  'Access Point': ['wlan-ap'],
  Gateway: ['router'],
};

/** WAN pseudo-device types and the uplink kind each stands for. */
const WAN_TYPES = { Internet: 'internet', LTE: 'lte' };
const WAN_STATUS = { up: true, down: false };

const isMac = (value) => Boolean(normalizeMac(value)) && /[:.-]/.test(String(value));

/** One end's view of a link: its own port, and what is at the far end. */
function neighborOf(localPort, far, farPort) {
  return makeNeighbor({
    localPort,
    chassisId: far.mac || far.name,
    portId: farPort,
    sysName: isMac(far.name) ? null : far.name,
    sysDesc: far.model,
    mgmtIp: far.ipv4,
    capabilities: MANAGED_CAPABILITIES[far.type] || [],
    protocol: 'cloud',
  });
}

const portNames = (list) => (Array.isArray(list) ? list : []).map((p) => p?.name || null);

/**
 * @param {Object[]} replies - topology replies, one per site
 * @returns {Map<string, {neighbors: Object[], identity: {chassisId, sysName}, online: boolean, wan: Object|null}>} by serial,
 *   for every managed device the topology lists
 */
function parseCentralTopology(replies) {
  const bySerial = new Map();
  const uplinks = new Map(); // serial -> WAN uplinks

  for (const reply of replies) {
    const devices = new Map();
    for (const device of reply?.devices || []) {
      if (!device?.serial) continue;
      devices.set(device.serial, device);
      if (MANAGED_CAPABILITIES[device.type] && !bySerial.has(device.serial)) {
        bySerial.set(device.serial, {
          neighbors: [],
          identity: { chassisId: normalizeMac(device.mac), sysName: device.name || null },
          online: device.status === 'ONLINE',
        });
      }
    }

    for (const link of reply?.links || []) {
      const from = devices.get(link?.from);
      const to = devices.get(link?.to);
      if (!from || !to) continue;
      const wan = [from, to].find((d) => WAN_TYPES[d.type]);
      if (wan) {
        const { serial } = wan === from ? to : from;
        if (!uplinks.has(serial)) uplinks.set(serial, []);
        uplinks.get(serial).push({
          name: wan.name || wan.type, kind: WAN_TYPES[wan.type], up: WAN_STATUS[String(wan.status).toLowerCase()],
        });
        continue;
      }
      const fromPorts = portNames(link.fromPortList);
      const toPorts = portNames(link.toPortList);
      // Ports pair up by position (a LAG lists its members on both sides).
      const count = Math.max(fromPorts.length, toPorts.length);
      for (let i = 0; i < count; i++) {
        const fromPort = fromPorts[i] ?? fromPorts[0] ?? null;
        const toPort = toPorts[i] ?? toPorts[0] ?? null;
        const add = (serial, neighbor) => {
          const entry = bySerial.get(serial);
          if (entry && neighbor) entry.neighbors.push(neighbor);
        };
        if (fromPort) add(from.serial, neighborOf(fromPort, to, toPort));
        if (toPort) add(to.serial, neighborOf(toPort, from, fromPort));
      }
    }
  }

  for (const [serial, entry] of bySerial) entry.wan = makeWanSnapshot({ uplinks: uplinks.get(serial) });
  return bySerial;
}

module.exports = { parseCentralTopology };
