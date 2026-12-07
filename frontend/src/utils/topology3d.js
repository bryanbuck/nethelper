/**
 * The Network Map's experimental 3D view, as plain data (no three.js): where
 * each node, link, VTEP and tunnel goes, and how each is styled. The renderer
 * (components/topology/TopologyCanvas3D.vue) only turns this into meshes, so
 * everything here is unit-tested.
 *
 * Layout is "stacked planes": the floor is the 2D map's own layout (saved
 * positions first, then dagre; utils/topologyLayout.js), so the two views
 * agree and nothing new is stored. With the VXLAN overlay on, each VTEP gets
 * a ring on a plane above its switch, tied to it by a tether, and tunnels are
 * arcs between rings on that plane. Styles come from the same models the 2D
 * canvas uses (models/topology-vlans.js, models/topology-vxlan.js).
 */
import { NODE_SIZE } from './topologyLayout'
import { edgeVlanStatus, edgeMismatch } from '@/models/topology-vlans'
import { visibleTunnels, tunnelStatusFor } from '@/models/topology-vxlan'

/** 2D layout pixels per 3D world unit. */
export const UNIT = 40
/** Height of the top of a device on the floor, and of the overlay plane. */
export const FLOOR_TOP = 0.8
/** Lowest overlay plane height; a wider map raises it so the planes stay apart. */
export const OVERLAY_Y = 9
/** Gap between parallel links of one pair of nodes. */
const PARALLEL_GAP = 0.35

const centerOf = (node, pos) => {
  const size = NODE_SIZE[node.kind] || NODE_SIZE.device
  return { x: pos.x + size.width / 2, y: pos.y + size.height / 2 }
}

/** Where a scene id sits: a floor node's top, or its VTEP ring (`vtep:<id>`). */
export const vtepId = (nodeId) => `vtep:${nodeId}`
export const floorIdOf = (sceneId) => (sceneId.startsWith('vtep:') ? sceneId.slice(5) : sceneId)

/**
 * Raised arc between two overlay points: a quadratic Bézier whose control
 * point sits above the midpoint, higher for longer tunnels.
 */
export function arcControl(a, b) {
  const d = Math.hypot(b[0] - a[0], b[2] - a[2])
  return [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + Math.max(1.5, d * 0.25), (a[2] + b[2]) / 2]
}

/** Point at t (0..1) on the quadratic Bézier a → c → b. */
export function arcPoint(a, c, b, t) {
  const u = 1 - t
  return [0, 1, 2].map((i) => u * u * a[i] + 2 * u * t * c[i] + t * t * b[i])
}

/**
 * @param {Object} graph - the Network Map graph (GET /topology/graph)
 * @param {Object} positions - { nodeId: { x, y } } from layoutTopology()
 * @param {Object} [options]
 * @param {number|null} [options.vlan] - VLAN overlay value
 * @param {boolean} [options.showMismatches]
 * @param {boolean} [options.vxlan] - VXLAN overlay on
 * @param {number|null} [options.vni]
 * @param {Map} [options.vlanRoles] - from vlanNodeRoles()
 * @param {Map} [options.vxlanRoles] - from vxlanNodeRoles()
 * @returns {{ nodes, links, vteps, tunnels, bounds }} bounds: the floor's
 *   extent, `radius`, `overlayY` (the overlay plane's height) and `top`
 */
export function scenePlan(graph, positions, {
  vlan = null, showMismatches = false, vxlan = false, vni = null, vlanRoles = new Map(), vxlanRoles = new Map()
} = {}) {
  const shown = (graph?.nodes || []).filter((n) => vxlan || !n.data?.tunnelOnly)
  const pts = shown.map((n) => centerOf(n, positions?.[n.id] || { x: 0, y: 0 }))
  const cx = pts.length ? (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2 : 0
  const cy = pts.length ? (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2 : 0

  const nodes = shown.map((n, i) => {
    let role = null
    if (vxlan) role = vxlanRoles.get(n.id) || 'absent'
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
  const overlayY = Math.max(OVERLAY_Y, Math.round(bounds.radius * 0.45))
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
        faded: vxlan || (vlan === null && showMismatches && !mismatch)
      })
    })
  }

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

  bounds.top = vxlan && vteps.length ? overlayY : FLOOR_TOP
  return { nodes, links, vteps, tunnels, bounds }
}

/**
 * The 3D points a path hop travels through, for the ride: a straight line
 * between floor tops, straight up/down a tether, or along a tunnel's arc.
 * `plan` is scenePlan()'s result; returns [] when an end isn't in the scene.
 */
export function hopPoints(plan, hop, steps = 24) {
  const at = (sceneId) => {
    const node = plan.nodes.find((n) => n.id === floorIdOf(sceneId))
    if (!node) return null
    if (sceneId.startsWith('vtep:')) return [node.x, plan.bounds.overlayY, node.z]
    return [node.x, (node.kind === 'device' ? FLOOR_TOP : FLOOR_TOP * 0.6) + 0.5, node.z]
  }
  const a = at(hop.from)
  const b = at(hop.to)
  if (!a || !b) return []
  if (hop.kind !== 'tunnel') return [a, b]
  const c = arcControl(a, b)
  return Array.from({ length: steps + 1 }, (_, i) => arcPoint(a, c, b, i / steps))
}
