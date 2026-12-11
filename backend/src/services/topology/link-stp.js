/**
 * Spanning tree on the Network Map's links: which end of a link STP blocks,
 * and for which VLANs, from the per-port STP state Port Identity stores
 * (PortReadState.portSummary[port].stp, the shape of ports/stp.js). The map's
 * Trace path leaves blocked links out, so within a VLAN it follows the tree
 * STP leaves rather than any cable.
 *
 * LLDP/CDP name a LAG's member ports while STP names the LAG, so a member
 * end takes its LAG's state where the VLAN snapshot says which LAG it is in
 * (AOS-CX today). A blocked aggregate no link end leads to is listed on its
 * device (`unplaced`), so a path through that device can say so.
 *
 * Which VLANs a block covers comes from the instance names: the CIST/MST0/
 * IST (or no instance at all) covers every VLAN, an RPVST/PVST instance one
 * VLAN, any other MST instance VLANs that aren't read (null).
 *
 * Pure: the caller loads the rows. Nothing here contacts a device.
 */

const { normalizePortName } = require('./neighbor');

const AGGREGATE = /^(lag|po|port-channel|trk|ae|bond)\d/i;

/** 'all' | VLAN id | null (an instance whose VLANs aren't known) */
function instanceScope(name) {
  const s = String(name ?? '').trim().toLowerCase();
  if (!s) return 'all';
  if (/^(mstp?,0|mst0|ist|cist|instance 0|0)$/.test(s)) return 'all';
  const vlan = /^(?:rpvst|pvst|vstp),(\d{1,4})$/.exec(s) || /^vlan0*(\d{1,4})$/.exec(s);
  if (vlan) return Number(vlan[1]);
  return null;
}

/** The VLANs a port's block covers: 'all', a list of ids, or null (some aren't known). */
function blockedVlans(stp) {
  const scopes = (stp.instances || []).map(instanceScope);
  if (!scopes.length || scopes.includes('all')) return 'all';
  if (scopes.includes(null)) return null;
  return [...new Set(scopes)].sort((a, b) => a - b);
}

const isBlocking = (stp) => Boolean(stp) && (stp.state === 'blocking' || (stp.inconsistent || []).length > 0);

/**
 * @param {Object} graph       { nodes, edges } (mutated: edge.stp, node.data.stp)
 * @param {Map} snapshots      map node id -> VLAN snapshot (for LAG membership)
 * @param {Map} stpByDevice    deviceId -> { readAt: Date|string|null, ports: Map(port key -> stp) }
 */
function applyLinkStp(graph, snapshots, stpByDevice) {
  if (!stpByDevice) return;
  const used = new Map();
  const deviceOf = (nodeId) => (String(nodeId).startsWith('device:') ? nodeId.slice('device:'.length) : null);

  for (const node of graph.nodes) {
    if (node.kind !== 'device') continue;
    const entry = stpByDevice.get(node.data.deviceId);
    const readAt = entry?.readAt ? new Date(entry.readAt).toISOString() : null;
    node.data.stp = { readAt, unplaced: [] };
  }

  for (const edge of graph.edges) {
    const blocked = [];
    for (const [nodeId, port] of [[edge.source, edge.sourcePort], [edge.target, edge.targetPort]]) {
      const deviceId = deviceOf(nodeId);
      const ports = deviceId && stpByDevice.get(deviceId)?.ports;
      if (!ports || !port) continue;
      const key = normalizePortName(port);
      let stp = ports.get(key);
      let via = null;
      if (!stp) {
        const lag = snapshots.get(nodeId)?.ports?.[key]?.lag;
        if (lag) {
          via = String(lag);
          stp = ports.get(normalizePortName(lag));
        }
      }
      if (!used.has(deviceId)) used.set(deviceId, new Set());
      used.get(deviceId).add(normalizePortName(via || key));
      if (!isBlocking(stp)) continue;
      blocked.push({
        node: nodeId,
        port: String(port),
        ...(via && { via }),
        role: stp.role ?? null,
        instances: stp.instances || [],
        inconsistent: stp.inconsistent || [],
        vlans: blockedVlans(stp),
      });
    }
    edge.stp = blocked.length ? { blocked } : null;
  }

  for (const node of graph.nodes) {
    if (node.kind !== 'device') continue;
    const ports = stpByDevice.get(node.data.deviceId)?.ports;
    if (!ports) continue;
    const seen = used.get(node.data.deviceId) || new Set();
    for (const [key, stp] of ports) {
      if (AGGREGATE.test(key) && isBlocking(stp) && !seen.has(key)) node.data.stp.unplaced.push(key);
    }
  }
}

/**
 * Per device, the STP state the Ports tab shows: summaries merged oldest read
 * first (newest wins per port, as port-view.service.js does), and the newest
 * time any source read spanning tree.
 *
 * @param {Array<{ deviceId, readAt, stpReadAt, portSummary }>} rows PortReadState
 * @returns {Map} deviceId -> { readAt, ports: Map(port key -> stp) }
 */
function stpByDeviceFrom(rows = []) {
  const merged = new Map();
  for (const row of [...rows].sort((a, b) => new Date(a.readAt || 0) - new Date(b.readAt || 0))) {
    if (!merged.has(row.deviceId)) merged.set(row.deviceId, { readAt: null, summary: {} });
    const entry = merged.get(row.deviceId);
    if (row.stpReadAt && (!entry.readAt || new Date(row.stpReadAt) > new Date(entry.readAt))) entry.readAt = row.stpReadAt;
    for (const [key, value] of Object.entries(row.portSummary || {})) entry.summary[key] = { ...entry.summary[key], ...value };
  }
  const out = new Map();
  for (const [deviceId, { readAt, summary }] of merged) {
    const ports = new Map();
    for (const [key, value] of Object.entries(summary)) if (value?.stp) ports.set(normalizePortName(key), value.stp);
    out.set(deviceId, { readAt, ports });
  }
  return out;
}

module.exports = {
  applyLinkStp, stpByDeviceFrom, instanceScope, blockedVlans,
};
