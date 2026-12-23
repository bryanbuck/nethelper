/**
 * The Network Map's 3D view, as plain data (no three.js): where
 * each node, link, VTEP and tunnel goes, and how each is styled. The renderer
 * (components/topology/TopologyCanvas3D.vue) only turns this into meshes, so
 * everything here is unit-tested.
 *
 * Layout is "stacked planes": the floor is the 2D map's own layout (saved
 * positions first, then dagre; utils/topologyLayout.js), so the two views
 * agree and nothing new is stored. Above it, any number of VLAN tiers (up to
 * MAX_VLAN_LAYERS), one plane per VLAN: a pad over each device that carries
 * it, spans along the links that carry it (or don't pass it on one side), a
 * marker where it is routed. Above those, with the VXLAN layer on, each
 * VTEP's ring and the tunnels as arcs; a VLAN pad joins its VTEP's ring when
 * the VTEP maps a VNI to that VLAN. Without the VXLAN layer, a tunnel that
 * extends a VLAN shows as an arc on that VLAN's own plane. 2D has to pick
 * one overlay; here they show together. Styles come from the same models the
 * 2D canvas uses (models/topology-vlans.js, models/topology-vxlan.js).
 *
 * Spanning tree (models/topology-stp.js): a floor link carries `stp`
 * ('blocked' | 'partial' | null, as in 2D) and a VLAN span `blocked` for its
 * VLAN; both carry `stops`, a point a quarter of the way in from each end STP
 * blocks, where the renderer draws a collar around the line.
 *
 * Beyond the gateways (`graph.beyond`): clouds (kind `cloud`) and
 * gateways that are nowhere on the map (kind `hop`) join `nodes`,
 * their lines are `beyond`, never `links`, so no tier or path uses them.
 *
 * Scene ids: a floor node is its graph id, `vlan:<vlan>:<id>` its pad on a
 * VLAN tier, `vtep:<id>` its VTEP ring.
 */
import { NODE_SIZE } from './topologyLayout'
import { edgeVlanStatus, edgeMismatch, vlanNodeRoles, vlanEdgeAt, vlanEdgeKind, isManagementVlan } from '@/models/topology-vlans'
import { visibleTunnels, tunnelStatusFor } from '@/models/topology-vxlan'
import { edgeStpState, edgeStpBlocked, stpBlockedEnds } from '@/models/topology-stp'

/** 2D layout pixels per 3D world unit. */
export const UNIT = 40
/** Height of the top of a device on the floor, and of the overlay plane. */
export const FLOOR_TOP = 0.8
/** Lowest overlay plane height; a wider map raises it so the planes stay apart. */
export const OVERLAY_Y = 9
/** How far along a link, from the blocked end, its STP collar sits. */
const STOP_AT = 0.25

/** Where to draw the STP collars on a line from `a` (source end) to `b` (target end). */
function stpStops(edge, a, b) {
  return stpBlockedEnds(edge)
    .filter((node) => node === edge.source || node === edge.target)
    .map((node) => {
      const [from, to] = node === edge.source ? [a, b] : [b, a]
      return { node, at: from.map((v, i) => v + (to[i] - v) * STOP_AT), toward: to }
    })
}

/** Gap between parallel links of one pair of nodes. */
const PARALLEL_GAP = 0.35
/** VLAN tiers shown at once. */
export const MAX_VLAN_LAYERS = 6
/**
 * One color per VLAN tier, by position. Kept clear of the status colors
 * (green online, red offline/down, amber warning) so a tier never reads as a
 * state; tested for distinctness, not tied to a theme.
 */
export const LAYER_COLORS = ['#4e79a7', '#b07aa1', '#17a2b8', '#9c755f', '#e377c2', '#7f7fff']

const centerOf = (node, pos) => {
  const size = NODE_SIZE[node.kind] || NODE_SIZE.device
  return { x: pos.x + size.width / 2, y: pos.y + size.height / 2 }
}

export const vtepId = (nodeId) => `vtep:${nodeId}`
export const padId = (vlan, nodeId) => `vlan:${vlan}:${nodeId}`
/** The graph node a scene id stands for, and on which tier. */
export function parseSceneId(sceneId) {
  if (sceneId.startsWith('vtep:')) return { nodeId: sceneId.slice(5), tier: 'vtep', vlan: null }
  const pad = /^vlan:(\d+):(.+)$/.exec(sceneId)
  if (pad) return { nodeId: pad[2], tier: 'vlan', vlan: Number(pad[1]) }
  return { nodeId: sceneId, tier: 'floor', vlan: null }
}

/**
 * Raised arc between two overlay points: a quadratic Bézier whose control
 * point sits above the midpoint, higher for longer tunnels.
 */
export function arcControl(a, b) {
  const d = Math.hypot(b[0] - a[0], b[2] - a[2])
  return [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + Math.max(1.5, d * 0.25), (a[2] + b[2]) / 2]
}

/** Point at t (0..1) on the quadratic Bézier a → c → b. */
/** A pad's halo radius from its edge's size (hosts = ports + clients), or 0. */
export function reachOf(edge) {
  if (!edge) return 0
  const hosts = edge.ports + edge.clients + (edge.watched?.length || 0)
  return hosts ? Math.min(MAX_REACH, 1.1 + 0.4 * Math.log2(1 + hosts)) : 0
}

export const MAX_REACH = 3

export function arcPoint(a, c, b, t) {
  const u = 1 - t
  return [0, 1, 2].map((i) => u * u * a[i] + 2 * u * t * c[i] + t * t * b[i])
}

/**
 * @param {Object} graph - the Network Map graph (GET /topology/graph)
 * @param {Object} positions - { nodeId: { x, y } } from layoutTopology()
 * @param {Object} [options]
 * @param {number|null} [options.vlan] - VLAN overlay value (2D-style floor coloring)
 * @param {number[]} [options.vlans] - VLAN tiers, bottom to top
 * @param {boolean} [options.showMismatches]
 * @param {boolean} [options.vxlan] - VXLAN overlay on
 * @param {number|null} [options.vni]
 * @param {Map} [options.vlanRoles] - from vlanNodeRoles()
 * @param {Map} [options.vxlanRoles] - from vxlanNodeRoles()
 * @returns {{ nodes, links, beyond, vlanLayers, risers, vteps, joins, tunnels, bounds }} bounds:
 *   the floor's extent, `radius`, `overlayY` (the VXLAN plane's height) and `top`
 */
export function scenePlan(graph, positions, {
  vlan = null, vlans = [], showMismatches = false, vxlan = false, vni = null, vlanRoles = new Map(), vxlanRoles = new Map()
} = {}) {
  const layerIds = [...new Set(vlans)].slice(0, MAX_VLAN_LAYERS)
  const shown = [...(graph?.nodes || []).filter((n) => vxlan || !n.data?.tunnelOnly), ...(graph?.beyond?.nodes || [])]
  const pts = shown.map((n) => centerOf(n, positions?.[n.id] || { x: 0, y: 0 }))
  const cx = pts.length ? (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2 : 0
  const cy = pts.length ? (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2 : 0

  const nodes = shown.map((n, i) => {
    let role = null
    if (n.kind === 'cloud' || n.kind === 'hop') role = null
    else if (vxlan) role = vxlanRoles.get(n.id) || 'absent'
    else if (vlan !== null) role = vlanRoles.get(n.id) || 'unknown'
    return {
      id: n.id,
      kind: n.kind,
      x: (pts[i].x - cx) / UNIT,
      z: (pts[i].y - cy) / UNIT,
      role,
      dim: n.kind !== 'device' || !!n.data?.outOfScope || role === 'absent'
    }
  })
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const xs = nodes.map((n) => n.x)
  const zs = nodes.map((n) => n.z)
  const bounds = nodes.length
    ? { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }
    : { minX: 0, maxX: 0, minZ: 0, maxZ: 0 }
  bounds.radius = Math.max(6, Math.hypot(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) / 2)
  // Tiers spread with the map's size so they stay apart from an overview.
  const tierGap = Math.max(3.5, Math.round(bounds.radius * 0.16))
  const layerY = (i) => FLOOR_TOP + tierGap * (i + 1)
  const overlayY = Math.max(OVERLAY_Y, Math.round(bounds.radius * 0.45), layerIds.length ? layerY(layerIds.length - 1) + tierGap : 0)
  bounds.overlayY = overlayY
  const top = (n) => [n.x, n.kind === 'device' ? FLOOR_TOP : FLOOR_TOP * 0.6, n.z]
  const nodesById = new Map((graph?.nodes || []).map((n) => [n.id, n]))

  // Parallel links between one pair spread sideways so each stays clickable.
  const pairs = new Map()
  for (const e of graph?.edges || []) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue
    const key = [e.source, e.target].sort().join('~')
    if (!pairs.has(key)) pairs.set(key, [])
    pairs.get(key).push(e)
  }
  const links = []
  for (const group of pairs.values()) {
    group.forEach((e, k) => {
      const a = top(byId.get(e.source))
      const b = top(byId.get(e.target))
      const offset = (k - (group.length - 1) / 2) * PARALLEL_GAP
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1
      const nx = -(b[2] - a[2]) / len
      const nz = (b[0] - a[0]) / len
      const shift = (p) => [p[0] + nx * offset, p[1], p[2] + nz * offset]
      const status = vlan === null ? null : edgeVlanStatus(e, vlan, nodesById)
      const mismatch = vlan === null && showMismatches && !!edgeMismatch(e)
      const ghost = byId.get(e.source).kind === 'ghost' || byId.get(e.target).kind === 'ghost'
      const stp = vxlan || status === 'absent' ? null : edgeStpState(e, vlan)
      links.push({
        id: e.id,
        source: e.source,
        target: e.target,
        a: shift(a),
        b: shift(b),
        status,
        mismatch,
        ghost,
        oneway: !e.bidirectional && !ghost && !status,
        stp,
        stops: stp ? stpStops(e, shift(a), shift(b)) : [],
        faded: vxlan || layerIds.length > 0 || (vlan === null && showMismatches && !mismatch)
      })
    })
  }

  const beyond = (graph?.beyond?.edges || []).filter((e) => byId.has(e.source) && byId.has(e.target)).map((e, _, all) => {
    // Several uplinks of one gateway spread sideways, as parallel links do.
    const group = all.filter((x) => x.source === e.source && x.target === e.target)
    const offset = (group.indexOf(e) - (group.length - 1) / 2) * PARALLEL_GAP * 2
    const shift = (p) => [p[0] + offset, p[1], p[2]]
    return { id: e.id, a: shift(top(byId.get(e.source))), b: shift(top(byId.get(e.target))), dashed: e.how === 'route', down: e.up === false, faded: vxlan || layerIds.length > 0 || showMismatches }
  })

  const vteps = []
  const tunnels = []
  if (vxlan) {
    for (const n of nodes) {
      if (!['vtep', 'isolated'].includes(n.role)) continue
      vteps.push({ id: vtepId(n.id), nodeId: n.id, role: n.role, at: [n.x, overlayY, n.z], from: top(n) })
    }
    const vtepAt = new Map(vteps.map((v) => [v.nodeId, v.at]))
    // A tunnel's end that isn't a VTEP for the selected VNI still gets its
    // ring position, so a one-sided tunnel has somewhere to land.
    const ringOf = (id) => vtepAt.get(id) || (byId.has(id) ? [byId.get(id).x, overlayY, byId.get(id).z] : null)
    for (const t of visibleTunnels(graph?.vxlan?.tunnels, vni)) {
      const a = ringOf(t.source)
      const b = ringOf(t.target)
      if (!a || !b) continue
      tunnels.push({ id: t.id, source: t.source, target: t.target, status: tunnelStatusFor(t, vni), a, control: arcControl(a, b), b })
    }
  }

  // --- VLAN tiers ---
  const edgesById = new Map((graph?.edges || []).map((e) => [e.id, e]))
  const vxlanVnis = graph?.vxlan?.vnis || []
  // VNI → { nodeId → local VLAN } from the VTEPs' own maps.
  const vniVlans = new Map(vxlanVnis.map((entry) => [entry.vni, new Map(entry.vteps.map((v) => [v.node, v.vlan]))]))
  const ringAt = new Map(vteps.map((v) => [v.nodeId, v.at]))
  const vlanLayers = []
  const joins = []
  const topPad = new Map() // nodeId -> highest pad y
  layerIds.forEach((id, i) => {
    const y = layerY(i)
    const entry = (graph?.vlans || []).find((v) => v.id === id) || null
    const roles = vlanNodeRoles(entry, graph?.nodes || [])
    const pads = []
    for (const n of nodes) {
      const role = roles.get(n.id)
      if (!['routes', 'island', 'carries'].includes(role)) continue
      // Past the device: a halo sized by the hosts it puts on the VLAN, or
      // 'transit' when it only passes the VLAN between links.
      const edgeKind = vlanEdgeKind(nodesById.get(n.id), id)
      const edge = edgeKind === 'hosts' ? vlanEdgeAt(nodesById.get(n.id), id) : null
      const source = nodesById.get(n.id)
      pads.push({
        id: padId(id, n.id),
        nodeId: n.id,
        role,
        at: [n.x, y, n.z],
        edgeKind,
        edge,
        reach: reachOf(edge),
        // Taken from the switch port (an AP, a host), and its management VLAN.
        inferred: Boolean(source?.data?.vlans?.inferred),
        management: isManagementVlan(source, id)
      })
      topPad.set(n.id, Math.max(topPad.get(n.id) || 0, y))
    }
    const padOf = new Set(pads.map((p) => p.nodeId))
    const spans = []
    for (const link of links) {
      if (!padOf.has(link.source) || !padOf.has(link.target)) continue
      const status = edgeVlanStatus(edgesById.get(link.id), id, nodesById)
      if (status !== 'carried' && status !== 'pruned') continue
      const edge = edgesById.get(link.id)
      const a = [link.a[0], y, link.a[2]]
      const b = [link.b[0], y, link.b[2]]
      const blocked = edgeStpBlocked(edge, id)
      spans.push({ id: `${id}:${link.id}`, edgeId: link.id, status, a, b, blocked, stops: blocked ? stpStops(edge, a, b) : [] })
    }
    // Tunnels that carry a VNI both ends map to this VLAN: the VLAN's own L2
    // extension, as an arc on this tier (or, with the VXLAN layer, a join
    // from each pad up to its ring).
    const bridges = []
    for (const t of graph?.vxlan?.tunnels || []) {
      for (const tv of t.vnis || []) {
        if (vxlan && vni !== null && tv !== vni) continue
        const map = vniVlans.get(tv)
        if (map?.get(t.source) !== id || map?.get(t.target) !== id) continue
        if (!padOf.has(t.source) || !padOf.has(t.target)) continue
        const status = tunnelStatusFor(t, tv)
        if (vxlan) {
          for (const end of [t.source, t.target]) {
            const ring = ringAt.get(end)
            const pad = pads.find((p) => p.nodeId === end)
            if (ring && !joins.some((j) => j.vlan === id && j.nodeId === end && j.vni === tv)) {
              joins.push({ id: `${padId(id, end)}>${tv}`, vlan: id, vni: tv, nodeId: end, a: pad.at, b: ring })
            }
          }
        } else {
          const a = pads.find((p) => p.nodeId === t.source).at
          const b = pads.find((p) => p.nodeId === t.target).at
          bridges.push({ id: `${id}:${t.id}:${tv}`, tunnelId: t.id, vni: tv, status, a, control: arcControl(a, b), b })
        }
      }
    }
    const px = pads.map((p) => p.at[0])
    const pz = pads.map((p) => p.at[2])
    vlanLayers.push({
      vlan: id,
      y,
      color: LAYER_COLORS[i % LAYER_COLORS.length],
      entry,
      pads,
      spans,
      bridges,
      extent: pads.length
        ? { minX: Math.min(...px), maxX: Math.max(...px), minZ: Math.min(...pz), maxZ: Math.max(...pz) }
        : null
    })
  })
  // One riser per device, from the floor to its highest pad, drawn as a beam
  // in segments: each one rises into a tier and takes that tier's color, so a
  // device's column shows which VLANs it carries without a line per VLAN.
  const risers = [...topPad].map(([nodeId, y]) => {
    const n = byId.get(nodeId)
    const stops = vlanLayers
      .filter((l) => l.pads.some((p) => p.nodeId === nodeId))
      .map((l) => ({ vlan: l.vlan, y: l.y, color: l.color }))
    let from = top(n)
    const segments = stops.map((stop) => {
      const segment = { vlan: stop.vlan, color: stop.color, from, to: [n.x, stop.y, n.z] }
      from = segment.to
      return segment
    })
    return { nodeId, from: top(n), to: [n.x, y, n.z], segments }
  })
  // A VTEP's tether starts where its riser ends, so the two never overlap.
  for (const vtep of vteps) {
    const y = topPad.get(vtep.nodeId)
    if (y !== undefined) vtep.from = [vtep.from[0], y, vtep.from[2]]
  }

  bounds.top = vxlan && vteps.length ? overlayY : layerIds.length ? layerY(layerIds.length - 1) : FLOOR_TOP
  return { nodes, links, beyond, vlanLayers, risers, vteps, joins, tunnels, bounds }
}

/**
 * The 3D points a path hop travels through, for the ride: a straight line
 * between floor tops or pads, straight up/down between tiers, or along a
 * tunnel's arc.
 * `plan` is scenePlan()'s result; returns [] when an end isn't in the scene.
 */
export function hopPoints(plan, hop, steps = 24) {
  const at = (sceneId) => {
    const { nodeId, tier, vlan } = parseSceneId(sceneId)
    const node = plan.nodes.find((n) => n.id === nodeId)
    if (!node) return null
    if (tier === 'vtep') return [node.x, plan.bounds.overlayY, node.z]
    if (tier === 'vlan') {
      const layer = plan.vlanLayers?.find((l) => l.vlan === vlan)
      return layer ? [node.x, layer.y + 0.4, node.z] : null
    }
    return [node.x, (node.kind === 'device' ? FLOOR_TOP : FLOOR_TOP * 0.6) + 0.5, node.z]
  }
  const a = at(hop.from)
  const b = at(hop.to)
  if (!a || !b) return []
  if (hop.kind !== 'tunnel') return [a, b]
  const c = arcControl(a, b)
  return Array.from({ length: steps + 1 }, (_, i) => arcPoint(a, c, b, i / steps))
}
