/**
 * The VLAN overlay's edge: where each VLAN reaches hosts, per switch.
 *
 * The VLAN overlay knows which switches carry a VLAN and which links pass it;
 * this adds what lies past the switches, from two sources already collected:
 *   - the switch's port configuration (the VLAN snapshot): access ports whose
 *     untagged VLAN it is, leaving out ports that lead to other network gear;
 *   - Port Identity's wired-client sightings (present or unconfirmed), whose
 *     VLAN comes from the switch's MAC table (else the cloud's).
 * Watched devices are named on the switch they are live on.
 *
 * Pure: the caller loads the rows. Nothing here contacts a device.
 */

const { normalizePortName } = require('./neighbor');
const { portVlans } = require('./vlan-membership');

const MAX_WATCHED = 20;
// Per VLAN: switches with hosts on it and their ports/clients/watched devices,
// devices that take it from their switch port (`inferred`), managed on it (`managed`).
const EMPTY_TOTAL = Object.freeze({
  devices: 0, ports: 0, clients: 0, watched: 0, inferred: 0, managed: 0,
});
// A port leads to network gear when its link's far end is one of these.
const INFRA_GHOSTS = new Set(['switch', 'gateway', 'access_point']);

/**
 * Ports of each map device that lead to network gear on the map (an LLDP/CDP
 * link to an inventory device that isn't watched, or to a neighbor that
 * announces itself as a switch, router or AP). Map node id -> Set(normalized port).
 */
function infraPorts(graph) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const isInfra = (id) => {
    const n = nodes.get(id);
    if (!n) return false;
    if (n.kind === 'device') return !n.data?.watched;
    return n.kind === 'ghost' && INFRA_GHOSTS.has(n.data?.guessedType);
  };
  const out = new Map();
  const add = (id, port) => {
    if (!port) return;
    if (!out.has(id)) out.set(id, new Set());
    out.get(id).add(normalizePortName(port));
  };
  for (const e of graph.edges) {
    if (isInfra(e.target)) add(e.source, e.sourcePort);
    if (isInfra(e.source)) add(e.target, e.targetPort);
  }
  return out;
}

/**
 * Ports of each map device whose LLDP/CDP neighbor is at the edge (a watched
 * device, or a neighbor that isn't a switch, router or AP: a phone, a host).
 * Map node id -> Set(normalized port).
 */
function hostLinkPorts(graph) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const isHost = (id) => {
    const n = nodes.get(id);
    if (!n) return false;
    if (n.kind === 'device') return Boolean(n.data?.watched);
    return n.kind === 'ghost' && !INFRA_GHOSTS.has(n.data?.guessedType);
  };
  const out = new Map();
  const add = (id, port) => {
    if (!port) return;
    if (!out.has(id)) out.set(id, new Set());
    out.get(id).add(normalizePortName(port));
  };
  for (const e of graph.edges) {
    if (isHost(e.target)) add(e.source, e.sourcePort);
    if (isHost(e.source)) add(e.target, e.targetPort);
  }
  return out;
}

/**
 * One device's edge per VLAN.
 * @param {object|null} snapshot - DeviceTopologyState.vlans
 * @param {Set<string>} infra - its ports that lead to network gear
 * @param {Array<{ port, vlan, count }>} clients - its sightings grouped by (port, vlan)
 * @param {Array<{ id, name, port, vlan }>} watched - watched devices live on it
 * @param {Set<string>} hostLinks - its ports with an edge host as LLDP/CDP neighbor
 * @returns {Array<{ vlan, ports, accessPorts, trunkPorts, clients, watched }>} sorted
 *   by VLAN; `ports` = access ports, trunks to a host (a client seen on the port
 *   in any VLAN, or a host neighbor), and other edge ports with a client in the VLAN
 */
function deviceEdge(snapshot, infra = new Set(), clients = [], watched = [], hostLinks = new Set()) {
  const byVlan = new Map();
  const entry = (vlan) => {
    if (!byVlan.has(vlan)) byVlan.set(vlan, { vlan, ports: new Set(), accessPorts: 0, trunkPorts: 0, clients: 0, watched: [] });
    return byVlan.get(vlan);
  };
  const occupied = new Set([...hostLinks, ...clients.map((c) => normalizePortName(c.port))]);
  for (const [key, port] of Object.entries(snapshot?.ports || {})) {
    if (infra.has(key)) continue;
    if (port.mode === 'access' && port.untagged != null) {
      const e = entry(port.untagged);
      e.accessPorts += 1;
      e.ports.add(key);
    } else if (port.mode === 'trunk' && occupied.has(key)) {
      // A trunk to a host (a hypervisor, a NAS, a phone with a PC): the edge
      // for every VLAN it passes. An unused trunk is left out.
      for (const vlan of portVlans(snapshot, port)) {
        const e = entry(vlan);
        e.trunkPorts += 1;
        e.ports.add(key);
      }
    }
  }
  for (const row of clients) {
    const key = normalizePortName(row.port);
    if (row.vlan == null || infra.has(key)) continue;
    const e = entry(row.vlan);
    e.clients += row.count;
    e.ports.add(key);
  }
  for (const w of watched) {
    if (w.vlan == null) continue;
    const e = entry(w.vlan);
    if (e.watched.length < MAX_WATCHED) e.watched.push({ id: w.id, name: w.name, port: w.port });
  }
  return [...byVlan.values()]
    .sort((a, b) => a.vlan - b.vlan)
    .map((e) => ({ ...e, ports: e.ports.size }));
}

/**
 * Adds `data.vlans.edge` (deviceEdge()) and `data.vlans.edgeSources`
 * ({ ports, clients }: whether each source has data for the device) to every
 * device node with a VLAN summary or client reads, and an `edge` total
 * (EMPTY_TOTAL's fields) to each graph.vlans entry. Mutates.
 *
 * @param graph - the built graph (nodes, edges)
 * @param vlans - graph.vlans entries
 * @param {Map<string, object>} snapshots - node id -> VLAN snapshot
 * @param {object} edgeInput
 * @param {Array<{ deviceId, port, vlan, count }>} edgeInput.clients
 * @param {Array<{ id, name, switchId, port, vlan }>} edgeInput.watched - live ones
 * @param {Set<string>} edgeInput.clientReads - device ids Port Identity has read
 */
function applyVlanEdge(graph, vlans, snapshots, { clients = [], watched = [], clientReads = new Set() } = {}) {
  const infra = infraPorts(graph);
  const hostLinks = hostLinkPorts(graph);
  const clientsBy = groupBy(clients, (c) => c.deviceId);
  const watchedBy = groupBy(watched, (w) => w.switchId);
  const totals = new Map();
  const total = (vlan) => {
    if (!totals.has(vlan)) totals.set(vlan, { ...EMPTY_TOTAL });
    return totals.get(vlan);
  };
  for (const node of graph.nodes) {
    // A device with inferred VLANs (an AP or host on a trunk, vlan-inference.js)
    // is itself the edge: counted per VLAN it receives, and where it is managed.
    const inferred = node.data?.vlans?.inferred;
    if (inferred) {
      for (const vlan of node.data.vlans.ids) {
        const t = total(vlan);
        t.inferred += 1;
        if (inferred.management?.vlan === vlan) t.managed += 1;
      }
      continue;
    }
    if (node.kind !== 'device' || node.data?.watched) continue;
    const id = node.data.deviceId;
    const snapshot = snapshots.get(node.id) || null;
    const hasPorts = Boolean(snapshot?.ports && Object.keys(snapshot.ports).length);
    const read = clientReads.has(id);
    if (!hasPorts && !read && !node.data.vlans) continue;
    const edge = deviceEdge(snapshot, infra.get(node.id), clientsBy.get(id), watchedBy.get(id), hostLinks.get(node.id));
    node.data.vlans = {
      ...(node.data.vlans || { ids: [], routed: [], source: null, collectedAt: null, error: null }),
      edge,
      edgeSources: { ports: hasPorts, clients: read },
    };
    for (const e of edge) {
      if (!e.ports && !e.watched.length) continue;
      const t = total(e.vlan);
      t.devices += 1;
      t.ports += e.ports;
      t.clients += e.clients;
      t.watched += e.watched.length;
    }
  }
  for (const entry of vlans) {
    entry.edge = totals.get(entry.id) || { ...EMPTY_TOTAL };
  }
}

function groupBy(list, key) {
  const out = new Map();
  for (const item of list) {
    const k = key(item);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(item);
  }
  return out;
}

module.exports = {
  applyVlanEdge, deviceEdge, infraPorts, hostLinkPorts,
};
