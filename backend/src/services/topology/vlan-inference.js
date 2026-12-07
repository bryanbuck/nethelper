/**
 * VLANs inferred from the switch port a device is on.
 *
 * Access points, watched devices and LLDP neighbors that announce themselves
 * as an AP, a phone or a station (a host) report no
 * VLANs of their own, so the VLAN overlay showed them as "no data" even when
 * the switch port they hang off was read. For such a device, the port's
 * configuration says what reaches it: the untagged VLAN and the tagged ones
 * (on an AP, typically its management VLAN and the VLANs its SSIDs bridge).
 *
 * Its management VLAN is the one with the most evidence: the VLAN the switch
 * learned the device's own MAC on (Port Identity), the VLAN whose routed
 * subnet holds the device's IP, else the port's untagged VLAN.
 *
 * The result is a claim about the device made from its neighbor's data, and
 * says so (`inferred`). Never used for a device that reports VLANs, nor for a
 * switch or gateway: a switch carries more than its uplink port shows.
 *
 * Pure: the caller supplies the graph, the read snapshots and the sightings.
 */

const { findPort, portVlans, makeVlanSnapshot } = require('./vlan-membership');
const { normalizeMac } = require('../../utils/device-key');

const INFERRED_TYPES = new Set(['access_point', 'endpoint']);
// A neighbor outside the inventory only when it says what it is: one that
// announces nothing could be an unmanaged switch.
const INFERRED_GHOSTS = new Set(['access_point', 'phone', 'host']);

/** May this node's VLANs be inferred from its neighbor's port? */
function inferable(node) {
  if (node.kind === 'device') return INFERRED_TYPES.has(node.data?.type) || Boolean(node.data?.watched);
  return node.kind === 'ghost' && INFERRED_GHOSTS.has(node.data?.guessedType);
}

/** '192.168.9.2/24' -> { net, mask } as 32-bit numbers, or null. */
function parseCidr(cidr) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/.exec(String(cidr || '').trim());
  if (!m) return null;
  const bits = Number(m[5]);
  if (bits < 1 || bits > 32) return null;
  const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
  const ip = ((Number(m[1]) << 24) | (Number(m[2]) << 16) | (Number(m[3]) << 8) | Number(m[4])) >>> 0;
  return { net: (ip & mask) >>> 0, mask };
}

function ipNumber(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || '').trim());
  return m ? (((Number(m[1]) << 24) | (Number(m[2]) << 16) | (Number(m[3]) << 8) | Number(m[4])) >>> 0) : null;
}

/** VLAN -> [{ net, mask }] from every read snapshot's routed interfaces. */
function routedSubnets(snapshots) {
  const out = new Map();
  for (const snap of snapshots.values()) {
    for (const r of snap?.routed || []) {
      const cidr = parseCidr(r.ip);
      if (!cidr) continue;
      if (!out.has(r.vlan)) out.set(r.vlan, []);
      out.get(r.vlan).push(cidr);
    }
  }
  return out;
}

/**
 * @param graph - built graph (nodes, edges)
 * @param {Map<string, object>} snapshots - node id -> read VLAN snapshot
 * @param {object} options
 * @param {Map<string, { mac, ip }>} options.identity - node id -> its MAC and IP
 * @param {Array<{ deviceId, port, mac, vlan }>} options.sightings - Port Identity
 *   sightings of those MACs (present or unconfirmed)
 * @returns {Map<string, { snapshot, inferred }>} for each node inferred:
 *   inferred = { from: [{ node, name, port }], management: { vlan, by[] } | null }
 */
function inferVlanSnapshots(graph, snapshots, { identity = new Map(), sightings = [] } = {}) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const subnets = routedSubnets(snapshots);
  const seen = new Map(); // mac -> [sighting]
  for (const s of sightings) {
    const mac = normalizeMac(s.mac);
    if (!mac) continue;
    if (!seen.has(mac)) seen.set(mac, []);
    seen.get(mac).push(s);
  }

  const out = new Map();
  for (const node of graph.nodes) {
    if (snapshots.has(node.id) || !inferable(node)) continue;
    const ports = [];
    const from = [];
    const names = new Map();
    for (const edge of graph.edges) {
      const mine = edge.source === node.id ? 'source' : edge.target === node.id ? 'target' : null;
      if (!mine) continue;
      const otherId = mine === 'source' ? edge.target : edge.source;
      const otherPort = mine === 'source' ? edge.targetPort : edge.sourcePort;
      const myPort = mine === 'source' ? edge.sourcePort : edge.targetPort;
      const snap = snapshots.get(otherId);
      const entry = findPort(snap, otherPort);
      if (!entry || entry.mode === 'routed' || !myPort) continue;
      const ids = portVlans(snap, entry);
      if (!ids.length) continue;
      for (const v of snap.vlans) if (ids.includes(v.id) && v.name && !names.has(v.id)) names.set(v.id, v.name);
      ports.push({
        port: myPort,
        mode: entry.mode,
        untagged: entry.untagged,
        tagged: ids.filter((v) => v !== entry.untagged),
        untaggedKnown: entry.untaggedKnown,
      });
      from.push({
        node: otherId, name: nodes.get(otherId)?.data?.name || otherId, port: entry.port, untagged: entry.untagged,
        untaggedKnown: entry.untaggedKnown !== false,
      });
    }
    if (!ports.length) continue;

    const vlanIds = [...new Set(ports.flatMap((p) => [p.untagged, ...p.tagged]).filter((v) => v != null))];
    const snapshot = makeVlanSnapshot({
      vlans: vlanIds.map((id) => ({ id, name: names.get(id) || null })),
      ports,
    });

    // Management VLAN: what the MAC table and the routed subnets say, else the native VLAN.
    const { mac, ip } = identity.get(node.id) || {};
    const fromDevices = new Set(from.map((f) => f.node));
    const learned = (seen.get(normalizeMac(mac)) || [])
      .filter((s) => fromDevices.has(`device:${s.deviceId}`) && s.vlan != null && vlanIds.includes(s.vlan))
      .map((s) => s.vlan);
    const ipNum = ipNumber(ip);
    const inSubnet = ipNum === null ? [] : vlanIds.filter((v) => (subnets.get(v) || []).some((c) => ((ipNum & c.mask) >>> 0) === c.net));
    const votes = new Map();
    const vote = (vlan, by) => {
      if (vlan == null) return;
      if (!votes.has(vlan)) votes.set(vlan, new Set());
      votes.get(vlan).add(by);
    };
    for (const v of learned) vote(v, 'mac-table');
    for (const v of inSubnet) vote(v, 'subnet');
    if (!votes.size) for (const f of from) if (f.untaggedKnown && f.untagged != null) vote(f.untagged, 'native');
    const [best] = [...votes].sort((a, b) => b[1].size - a[1].size || a[0] - b[0]);
    out.set(node.id, {
      snapshot,
      inferred: {
        from: from.map(({ node: id, name, port }) => ({ node: id, name, port })),
        management: best ? { vlan: best[0], by: [...best[1]].sort() } : null,
      },
    });
  }
  return out;
}

module.exports = { inferVlanSnapshots, parseCidr, inferable };
