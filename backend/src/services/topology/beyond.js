/**
 * What lies beyond the map's devices: the Internet and other clouds, and the
 * lines that reach them. Pure: no database access.
 *
 * Kept apart from the graph's nodes and edges (`graph.beyond`), as VXLAN
 * tunnels are: a cloud is not a device and a line to it is not a cable, so
 * nothing that walks links (Trace path, the blast-radius tool, VLAN islands,
 * the link count) can take a path through the Internet.
 *
 * A line's `how` says how it is known:
 *   uplink  a WAN uplink the device's cloud reported, with its state
 *   route   worked out: where a default route leads past the last thing known
 *   hop     read: a device's default route goes to this gateway. Drawn when no
 *           link on the map joins the two
 *   manual  drawn by a user (MapCloud); it replaces its end's worked-out line
 *
 * A next hop that is nowhere on the map is a node of its own (kind `hop`),
 * between the cloud and the devices that route to it. A public one is not: it is
 * already the Internet's side.
 *
 * A worked-out line reaches the Internet only on evidence (a public address, or
 * a device its cloud reports online); otherwise it ends at "Unknown network".
 */

const { isNetworkGear } = require('../../utils/device-platform');
const { bareIp } = require('./vxlan-membership');
const { isPublicIp } = require('./wan-snapshot');

const INTERNET = 'cloud:internet';
const UNKNOWN = 'cloud:unknown';
const CLOUD_KINDS = ['internet', 'mpls', 'vpn', 'other'];

const SHARED = {
  [INTERNET]: { name: 'Internet', cloud: 'internet' },
  [UNKNOWN]: { name: 'Unknown network', cloud: 'unknown' },
};

const nodeIdOf = (device) => `device:${device.id}`;

/** Node id -> the network it is in: nodes that links join, directly or through others. */
function networksOf(joined) {
  const parent = new Map();
  const find = (id) => {
    let root = id;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root);
    parent.set(id, root);
    return root;
  };
  for (const [a, b] of joined) parent.set(find(a), find(b));
  return find;
}

/** Address -> the map nodes that hold it: management addresses, routed interfaces, LLDP neighbors'. */
function addressIndex(nodes, devices, stateById, joined) {
  const byIp = new Map();
  const add = (value, holder) => {
    const ip = bareIp(value);
    if (!ip) return;
    if (!byIp.has(ip)) byIp.set(ip, new Map());
    byIp.get(ip).set(holder.id, holder);
  };
  for (const d of devices) {
    if (!isNetworkGear(d)) continue;
    const holder = { id: nodeIdOf(d), name: d.name, site: d.location || null };
    add(d.ipAddress, holder);
    for (const r of stateById.get(d.id)?.vlans?.routed || []) add(r.ip, holder);
  }
  const siteById = new Map(devices.map((d) => [nodeIdOf(d), d.location || null]));
  for (const n of nodes) {
    if (n.kind === 'ghost') {
      // A neighbor is at the site of the devices that see it.
      const seenBy = joined.filter(([, b]) => b === n.id).map(([a]) => siteById.get(a));
      add(n.data.mgmtIp, {
        id: n.id, name: n.data.name, site: seenBy[0] ?? null, ghost: true,
      });
    }
  }
  return byIp;
}

/**
 * Who holds a next hop, as `device` sees it. Unrelated networks use the same
 * private addresses, so a holder counts only at the device's own site or, when
 * there is none, where links join the two. An inventory device at the site beats
 * a neighbor there.
 */
function holdersOf(byIp, ip, device, networkOf) {
  const self = nodeIdOf(device);
  const all = [...(byIp.get(ip)?.values() || [])].filter((h) => h.id !== self);
  const here = all.filter((h) => h.site === (device.location || null));
  const found = [
    here.filter((h) => !h.ghost),
    here,
    all.filter((h) => networkOf(h.id) === networkOf(self)),
  ].find((list) => list.length) || [];
  return found.map(({ id, name }) => ({ id, name }));
}

/** The one port Port Identity saw an address on, on the device itself; null when none or several. */
function portOf(sightings, device, ip) {
  const ports = new Set(sightings.filter((s) => s.deviceId === device.id && s.ip === ip).map((s) => s.port));
  return ports.size === 1 ? [...ports][0] : null;
}

/** Evidence that a device reaches the Internet. */
const reachesInternet = (device, wan) => isPublicIp(wan?.publicIp)
  || (device.managementMode === 'cloud' && device.cloudStatus === 'online');

/**
 * Which of the devices sharing one next hop the line is drawn from: those that
 * route (a gateway, or two VLANs and more), else the best-connected one. A
 * floor of access switches with one default gateway is one line, not thirty.
 */
function pickSources(members, stateById, degree) {
  const routed = (d) => stateById.get(d.id)?.vlans?.routed?.length || 0;
  const routers = members.filter((d) => d.type === 'gateway' || routed(d) >= 2);
  if (routers.length) return routers;
  const links = (d) => degree.get(nodeIdOf(d)) || 0;
  return [...members].sort((a, b) => links(b) - links(a) || a.name.localeCompare(b.name)).slice(0, 1);
}

/**
 * Adds `data.wan` to the graph's device nodes and returns the clouds.
 * @param {Object} graph - buildGraph()'s nodes and edges
 * @param {Object} input
 * @param {Object[]} input.devices - every Device row
 * @param {Object[]} input.states - DeviceTopologyState rows
 * @param {Object[]} [input.clouds] - MapCloud rows
 * @param {string|null} [input.site] - the map's site, or null for all
 * @param {Array<[string, string]>} [input.joined] - the ends of every link, off this site's map too
 * @param {Object[]} [input.hopSightings] - PortClient rows holding a next hop's address
 * @returns {{ nodes: Object[], edges: Object[] }}
 */
function buildBeyond(graph, {
  devices, states = [], clouds = [], site = null, joined = [], hopSightings = [],
}) {
  const onMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const stateById = new Map(states.map((s) => [s.deviceId, s]));
  const byIp = addressIndex(graph.nodes, devices, stateById, joined);
  const networkOf = networksOf(joined);
  const degree = new Map();
  for (const e of graph.edges) for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) || 0) + 1);
  // Another site's device is on a site map only as a link's far end.
  const inScope = devices.filter((d) => isNetworkGear(d) && onMap.has(nodeIdOf(d)) && !onMap.get(nodeIdOf(d)).data.outOfScope);

  const manual = [];
  for (const cloud of clouds) {
    const ends = (Array.isArray(cloud.links) ? cloud.links : []).filter((l) => onMap.has(l?.node));
    // One whose devices are all gone stays on the full map, where it can be fixed or deleted.
    if (!ends.length && site) continue;
    manual.push({ cloud, ends });
  }
  const drawnByHand = new Set(manual.flatMap((m) => m.ends.map((l) => l.node)));

  const edges = [];
  const hops = [];
  const groups = new Map(); // one per site and unresolved next hop
  const usedAs = new Map(); // node id -> devices whose default gateway it is

  for (const device of inScope) {
    const state = stateById.get(device.id);
    const wan = state?.wan;
    if (!wan && !state?.wanError) continue;
    const id = nodeIdOf(device);
    const uplinks = wan?.uplinks || [];
    const routes = (wan?.routes || []).map((r) => ({ ...r, via: holdersOf(byIp, r.nextHop, device, networkOf) }));
    onMap.get(id).data.wan = {
      uplinks,
      routes,
      publicIp: wan?.publicIp || null,
      source: state.wanSource || null,
      collectedAt: state.wanCollectedAt || null,
      error: state.wanError || null,
    };

    for (const u of uplinks) {
      edges.push({
        id: `beyond:${id}:${u.name}`, source: INTERNET, target: id, how: 'uplink', name: u.name, kind: u.kind, up: u.up,
      });
    }
    for (const r of routes) {
      if (r.via.length === 1) {
        const key = r.via[0].id;
        if (!usedAs.has(key)) usedAs.set(key, []);
        usedAs.get(key).push(device);
      }
      // The uplinks say more than the route behind them does.
      if (r.via.length || uplinks.length) continue;
      const key = `${device.location || ''}|${r.nextHop}`;
      if (!groups.has(key)) groups.set(key, { nextHop: r.nextHop, members: new Map() });
      groups.get(key).members.set(device.id, device);
    }
  }

  const workedOut = (target, nextHop, members) => {
    if (drawnByHand.has(target)) return;
    const internet = isPublicIp(nextHop) || members.some((d) => reachesInternet(d, stateById.get(d.id)?.wan));
    edges.push({
      id: `beyond:${target}:${nextHop || 'gateway'}`,
      source: internet ? INTERNET : UNKNOWN,
      target,
      how: 'route',
      nextHop: nextHop || null,
      usedBy: members.map((d) => ({ id: nodeIdOf(d), name: d.name })),
    });
  };
  // From a gateway to a device whose default route goes there.
  const toGateway = (gateway, nextHop, device) => {
    const route = stateById.get(device.id).wan.routes.find((r) => r.nextHop === nextHop);
    edges.push({
      id: `beyond:${gateway}:${nodeIdOf(device)}`,
      source: gateway,
      target: nodeIdOf(device),
      how: 'hop',
      nextHop,
      interface: route?.interface || null,
      port: portOf(hopSightings, device, nextHop),
    });
  };
  for (const [key, { nextHop, members }] of groups) {
    const list = [...members.values()];
    const sources = pickSources(list, stateById, degree).filter((d) => !drawnByHand.has(nodeIdOf(d)));
    if (isPublicIp(nextHop)) {
      for (const d of sources) workedOut(nodeIdOf(d), nextHop, list);
    } else if (sources.length) {
      const id = `hop:${key}`;
      hops.push({ id, kind: 'hop', data: { name: nextHop, usedBy: list.map((d) => ({ id: nodeIdOf(d), name: d.name })) } });
      workedOut(id, nextHop, list);
      for (const d of sources) toGateway(id, nextHop, d);
    }
  }
  // A default gateway with nothing read about its own way out must still have
  // one. A switch might just hand on to another router, so only a gateway, or a
  // neighbor NetHelper can't read at all, gets the line.
  for (const [id, members] of usedAs) {
    const node = onMap.get(id);
    const readable = node?.kind === 'device' && (node.data.type !== 'gateway' || node.data.wan?.uplinks.length || node.data.wan?.routes.length);
    if (node && !readable) workedOut(id, null, members);
    // One that sends no LLDP (a firewall, a VM) would sit on the map unconnected.
    if (node && !members.some((d) => networkOf(nodeIdOf(d)) === networkOf(id))) {
      for (const d of pickSources(members, stateById, degree)) {
        toGateway(id, onMap.get(nodeIdOf(d)).data.wan.routes.find((r) => r.via.length === 1 && r.via[0].id === id).nextHop, d);
      }
    }
  }

  for (const { cloud, ends } of manual) {
    for (const l of ends) {
      edges.push({
        id: `beyond:${cloud.id}:${l.node}`, source: `cloud:${cloud.id}`, target: l.node, how: 'manual', name: l.label || null,
      });
    }
  }

  const used = new Set(edges.map((e) => e.source));
  return {
    nodes: [
      ...Object.entries(SHARED).filter(([id]) => used.has(id)).map(([id, data]) => ({ id, kind: 'cloud', data: { ...data, manual: false } })),
      ...hops,
      ...manual.map(({ cloud }) => ({
        id: `cloud:${cloud.id}`,
        kind: 'cloud',
        data: {
          name: cloud.name, cloud: cloud.kind, manual: true, cloudId: cloud.id, links: cloud.links || [],
        },
      })),
    ],
    edges,
  };
}

module.exports = { buildBeyond, CLOUD_KINDS };
