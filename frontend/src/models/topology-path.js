/**
 * Path trace for the Network Map's 3D ride: a way from one node to another
 * over what NetHelper collected, hop by hop. Never simulated traffic.
 *
 * The walk takes the fewest hops over cabled links (LLDP/CDP edges). With a
 * VLAN it takes only links that carry it (models/topology-vlans.js). With a
 * VNI it may also climb to the overlay at a VTEP that has the VNI, cross a
 * tunnel that carries it both ways, and come back down at the far VTEP
 * (models/topology-vxlan.js); climbing and descending cost nothing, so a
 * tunnel counts as one hop.
 *
 * `onLayer` (the 3D map with that VLAN's tier shown) runs the same walk on
 * the VLAN's tier: it enters the VLAN at the first device, crosses links pad
 * to pad, climbs to a ring only where the VTEP maps the VNI to that VLAN,
 * and leaves the VLAN at the last device.
 *
 * This is not the forwarding path: spanning tree, routing and ECMP are not
 * modelled, and `PATH_NOTE` says so wherever a path is shown.
 */
import { edgeVlanStatus } from './topology-vlans'
import { tunnelStatusFor } from './topology-vxlan'
import { vtepId, padId } from '@/utils/topology3d'

export const PATH_NOTE = 'Follows discovered LLDP/CDP links by fewest hops. Spanning tree, routing and ECMP aren\'t taken into account, so traffic may take another way.'

const nameOf = (nodesById, id) => nodesById.get(id)?.data?.name || id

function vniOn(node, vni) {
  return node?.data?.vxlan?.vnis?.find((v) => v.vni === vni) || null
}

/**
 * Adjacency for the walk. Each entry: { to, cost, hop } where hop is the
 * description shown for taking it.
 */
function buildAdjacency(graph, nodesById, { vlan, vni, onLayer }) {
  const layer = onLayer && vlan !== null
  const at = (id) => (layer ? padId(vlan, id) : id)
  const adj = new Map()
  const add = (from, entry) => {
    if (!adj.has(from)) adj.set(from, [])
    adj.get(from).push(entry)
  }
  const usable = (n) => n && n.kind !== 'subnet'

  for (const e of graph.edges || []) {
    if (!usable(nodesById.get(e.source)) || !usable(nodesById.get(e.target))) continue
    if (vlan !== null && edgeVlanStatus(e, vlan, nodesById) !== 'carried') continue
    const protocols = (e.protocols || []).map((p) => p.toUpperCase()).join('/')
    for (const [from, to, fromPort, toPort] of [[e.source, e.target, e.sourcePort, e.targetPort], [e.target, e.source, e.targetPort, e.sourcePort]]) {
      add(at(from), {
        to: at(to),
        cost: 1,
        hop: {
          kind: 'link',
          from: at(from),
          to: at(to),
          edgeId: e.id,
          text: `${nameOf(nodesById, from)}${fromPort ? ` ${fromPort}` : ''} → ${nameOf(nodesById, to)}${toPort ? ` ${toPort}` : ''}${protocols ? ` (${protocols})` : ''}`
        }
      })
    }
  }

  if (vni !== null) {
    const vniEntry = (graph.vxlan?.vnis || []).find((v) => v.vni === vni)
    for (const vtep of vniEntry?.vteps || []) {
      const node = nodesById.get(vtep.node)
      if (!node) continue
      // On a VLAN's tier, only a VTEP that maps this VNI to that VLAN joins them.
      if (layer && vtep.vlan !== vlan) continue
      const local = vniOn(node, vni)
      const where = local ? (local.kind === 'l3' ? `VRF ${local.vrf || '?'}` : local.vlan !== null ? `VLAN ${local.vlan}` : null) : null
      const name = nameOf(nodesById, vtep.node)
      const base = at(vtep.node)
      add(base, { to: vtepId(vtep.node), cost: 0, hop: { kind: 'up', from: base, to: vtepId(vtep.node), text: `${name} encapsulates${where ? ` ${where}` : ''} into VNI ${vni}` } })
      add(vtepId(vtep.node), { to: base, cost: 0, hop: { kind: 'down', from: vtepId(vtep.node), to: base, text: `${name} decapsulates VNI ${vni}${where ? ` onto ${where}` : ''}` } })
    }
    for (const t of graph.vxlan?.tunnels || []) {
      if (tunnelStatusFor(t, vni) !== 'carried') continue
      for (const [from, to] of [[t.source, t.target], [t.target, t.source]]) {
        const end = t.ends?.[from]
        const ips = end ? `${end.localIp || '?'} → ${end.remoteIp}` : null
        add(vtepId(from), {
          to: vtepId(to),
          cost: 1,
          hop: { kind: 'tunnel', from: vtepId(from), to: vtepId(to), tunnelId: t.id, text: `Tunnel ${nameOf(nodesById, from)} → ${nameOf(nodesById, to)}${ips ? `, ${ips}` : ''} (VNI ${vni})` }
        })
      }
    }
  }

  // On a tier: step onto the VLAN at a device and off it at a device. Only
  // the walk's two ends use these (nothing else leads to a floor node).
  if (layer) {
    for (const n of nodesById.values()) {
      if (n.kind === 'subnet') continue
      const name = nameOf(nodesById, n.id)
      add(n.id, { to: padId(vlan, n.id), cost: 0, hop: { kind: 'up', from: n.id, to: padId(vlan, n.id), text: `On VLAN ${vlan} at ${name}` } })
      add(padId(vlan, n.id), { to: n.id, cost: 0, hop: { kind: 'down', from: padId(vlan, n.id), to: n.id, text: `Off VLAN ${vlan} at ${name}` } })
    }
  }

  // Deterministic: neighbors in id order, so the same graph gives the same path.
  for (const list of adj.values()) list.sort((a, b) => a.cost - b.cost || a.to.localeCompare(b.to))
  return adj
}

/** 0-1 BFS: fewest cost-1 hops; returns { prev, dist }. */
function walk(adj, start) {
  const dist = new Map([[start, 0]])
  const prev = new Map()
  const deque = [start]
  while (deque.length) {
    const at = deque.shift()
    for (const entry of adj.get(at) || []) {
      const d = dist.get(at) + entry.cost
      if (dist.has(entry.to) && dist.get(entry.to) <= d) continue
      dist.set(entry.to, d)
      prev.set(entry.to, entry.hop)
      if (entry.cost === 0) deque.unshift(entry.to)
      else deque.push(entry.to)
    }
  }
  return { prev, dist }
}

function hopsTo(prev, start, end) {
  const hops = []
  for (let at = end; at !== start;) {
    const hop = prev.get(at)
    hops.unshift(hop)
    at = hop.from
  }
  return hops
}

/**
 * @param {Object} graph - the Network Map graph
 * @param {string} fromId - a node id (device:… or ghost:…)
 * @param {string} toId
 * @param {{ vlan?: number|null, vni?: number|null, onLayer?: boolean }} [options]
 * @returns {{ hops: Object[], stops: string[], note: string } | { hops: [], stops: [], reason: string }}
 */
export function tracePath(graph, fromId, toId, { vlan = null, vni = null, onLayer = false } = {}) {
  const nodesById = new Map((graph?.nodes || []).map((n) => [n.id, n]))
  const fail = (reason) => ({ hops: [], stops: [], reason })
  if (!fromId || !toId) return fail('Pick where the path starts and ends.')
  if (fromId === toId) return fail('Pick two different devices.')
  if (!nodesById.has(fromId) || !nodesById.has(toId)) return fail('That device isn\'t on this map.')

  const { prev } = walk(buildAdjacency(graph, nodesById, { vlan, vni, onLayer }), fromId)
  if (prev.has(toId)) {
    const hops = hopsTo(prev, fromId, toId)
    return { hops, stops: [fromId, ...hops.map((h) => h.to)], note: PATH_NOTE }
  }

  // No way under the VLAN: say which link on the open path stops it.
  const from = nameOf(nodesById, fromId)
  const to = nameOf(nodesById, toId)
  if (vlan !== null) {
    const open = walk(buildAdjacency(graph, nodesById, { vlan: null, vni }), fromId)
    if (open.prev.has(toId)) {
      const blocked = hopsTo(open.prev, fromId, toId).find((h) => {
        if (h.kind !== 'link') return false
        const edge = graph.edges.find((e) => e.id === h.edgeId)
        return edgeVlanStatus(edge, vlan, nodesById) !== 'carried'
      })
      if (blocked) {
        const edge = graph.edges.find((e) => e.id === blocked.edgeId)
        const why = { pruned: 'is not allowed on one side of', absent: 'is not carried on', unknown: 'has no VLAN data on' }[edgeVlanStatus(edge, vlan, nodesById)]
        return fail(`No path for VLAN ${vlan}: it ${why} the link ${nameOf(nodesById, blocked.from)} ↔ ${nameOf(nodesById, blocked.to)}.`)
      }
    }
  }
  return fail(`No discovered link connects ${from} to ${to}${vlan !== null ? ` for VLAN ${vlan}` : ''}.`)
}
