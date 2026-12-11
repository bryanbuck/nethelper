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
 * Links spanning tree blocks are left out (`edge.stp`, backend link-stp.js,
 * from Port Identity's last read), so within a VLAN the walk follows the
 * tree STP leaves. A switch whose STP wasn't read, and a blocked aggregate
 * whose member links aren't known, are named on the path (`stp`), not
 * guessed. Routing and ECMP are not modelled, and `PATH_NOTE` says so
 * wherever a path is shown.
 */
import { edgeVlanStatus } from './topology-vlans'
import { tunnelStatusFor } from './topology-vxlan'
import { vtepId, padId } from '@/utils/topology3d'
import { timeAgo } from './activity'

export const PATH_NOTE = 'Follows discovered LLDP/CDP links by fewest hops, leaving out links spanning tree blocks as last read. Routing and ECMP aren\'t taken into account, so traffic between VLANs may take another way.'

/**
 * Does spanning tree block this link for `vlan`? Without a VLAN picked, a
 * per-VLAN block (RPVST/PVST) doesn't count; one covering every VLAN, or an
 * MST instance whose VLANs aren't read, always does.
 */
export function edgeStpBlocked(edge, vlan = null) {
  return (edge?.stp?.blocked || []).some((b) => b.vlans === 'all' || b.vlans === null ||
    (vlan !== null && Array.isArray(b.vlans) && b.vlans.includes(vlan)))
}

/** "Sw-CoreA 1/1/49 (in lag1): Alternate, VLAN 10" for one blocked end. */
export function stpBlockText(block, nodesById) {
  const where = `${nameOf(nodesById, block.node)} ${block.port}${block.via ? ` (in ${block.via})` : ''}`
  const why = block.inconsistent?.length ? block.inconsistent.join(', ') : block.role || 'blocking'
  const vlans = block.vlans === 'all' ? ''
    : Array.isArray(block.vlans) ? `, VLAN ${block.vlans.join(', ')}`
      : `, ${(block.instances || []).join(', ') || 'an instance'} (its VLANs aren't read)`
  return `${where}: ${why}${vlans}`
}

const nameOf = (nodesById, id) => nodesById.get(id)?.data?.name || id

function vniOn(node, vni) {
  return node?.data?.vxlan?.vnis?.find((v) => v.vni === vni) || null
}

/**
 * Adjacency for the walk. Each entry: { to, cost, hop } where hop is the
 * description shown for taking it.
 */
function buildAdjacency(graph, nodesById, { vlan, vni, onLayer, stp = true }) {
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
    if (stp && edgeStpBlocked(e, vlan)) continue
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

  const edgesById = new Map((graph.edges || []).map((e) => [e.id, e]))
  const { prev } = walk(buildAdjacency(graph, nodesById, { vlan, vni, onLayer }), fromId)
  // The same walk if spanning tree blocked nothing: what STP made it go around.
  const blind = walk(buildAdjacency(graph, nodesById, { vlan, vni, onLayer, stp: false }), fromId)
  const blockedOn = (hops) => hops
    .filter((h) => h.kind === 'link' && edgeStpBlocked(edgesById.get(h.edgeId), vlan))
    .flatMap((h) => edgesById.get(h.edgeId).stp.blocked.map((b) => stpBlockText(b, nodesById)))
  if (prev.has(toId)) {
    const hops = hopsTo(prev, fromId, toId)
    const avoided = blind.prev.has(toId) ? blockedOn(hopsTo(blind.prev, fromId, toId)) : []
    return { hops, stops: [fromId, ...hops.map((h) => h.to)], note: PATH_NOTE, stp: pathStp(hops, edgesById, nodesById, { fromId, toId, avoided }) }
  }

  const from = nameOf(nodesById, fromId)
  const to = nameOf(nodesById, toId)
  // A way exists, but only through links spanning tree blocks.
  if (blind.prev.has(toId)) {
    const blocks = blockedOn(hopsTo(blind.prev, fromId, toId))
    return fail(`No forwarding path${vlan !== null ? ` for VLAN ${vlan}` : ''}: spanning tree blocks ${blocks.join('; ')}.`)
  }

  // No way under the VLAN: say which link on the open path stops it.
  if (vlan !== null) {
    const open = walk(buildAdjacency(graph, nodesById, { vlan: null, vni, stp: false }), fromId)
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

/**
 * What the path's switches say about spanning tree: the blocked links it went
 * around, switches on it whose STP wasn't read (a block there isn't known),
 * blocked aggregates whose member links aren't known, and the oldest read.
 */
function pathStp(hops, edgesById, nodesById, { fromId, toId, avoided }) {
  const ids = new Set([fromId, toId])
  for (const h of hops) {
    const e = h.kind === 'link' ? edgesById.get(h.edgeId) : null
    if (e) { ids.add(e.source); ids.add(e.target) }
  }
  const switches = [...ids].map((id) => nodesById.get(id))
    .filter((n) => n?.kind === 'device' && n.data?.type === 'switch' && n.data.stp)
  const read = switches.map((n) => n.data.stp.readAt).filter(Boolean).sort()
  return {
    avoided,
    unread: switches.filter((n) => !n.data.stp.readAt).map((n) => n.data.name || n.id),
    unplaced: switches.filter((n) => n.data.stp.unplaced?.length)
      .map((n) => ({ name: n.data.name || n.id, ports: n.data.stp.unplaced })),
    readAt: read[0] || null
  }
}

/** The ride bar's spanning-tree lines for a traced path: [{ text, warn }]. */
export function pathStpLines(path) {
  const stp = path?.stp
  if (!stp) return []
  const lines = []
  if (stp.avoided.length) lines.push({ text: `Goes around what spanning tree blocks: ${stp.avoided.join('; ')}.`, warn: false })
  if (stp.unread.length) {
    lines.push({ text: `Spanning tree not read on ${stp.unread.join(', ')}, so a link it blocks there isn't known.`, warn: true })
  }
  for (const u of stp.unplaced) {
    lines.push({ text: `Spanning tree blocks ${u.ports.join(', ')} on ${u.name}, but which links ${u.ports.length === 1 ? 'it carries' : 'they carry'} isn't known.`, warn: true })
  }
  if (stp.readAt) lines.push({ text: `Spanning tree as read ${timeAgo(stp.readAt)} (oldest on the path).`, warn: false })
  return lines
}
