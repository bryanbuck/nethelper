// The 3D map's scene plan: the floor is the 2D layout, VTEPs and tunnels go
// on the overlay plane, and styles come from the same overlay models as 2D.
import { createRequire } from 'node:module'
import { scenePlan, hopPoints, reachOf, UNIT, OVERLAY_Y, FLOOR_TOP, MAX_VLAN_LAYERS, MAX_REACH, LAYER_COLORS } from '@/utils/topology3d'
import { edgeCountText, vlanEdgeSummaryText } from '@/models/topology-vlans'
import { layoutTopology, NODE_SIZE } from '@/utils/topologyLayout'
import { vxlanNodeRoles } from '@/models/topology-vxlan'
import { tracePath } from '@/models/topology-path'

const require = createRequire(import.meta.url)
const { buildGraph } = require('../../../backend/src/services/topology/graph.js')
const { makeVxlanSnapshot } = require('../../../backend/src/services/topology/vxlan-membership.js')
const { parseCxVxlan } = require('../../../backend/src/services/topology/parsers/aos-cx-vxlan.js')

const mac = (n) => `aa:00:00:00:00:0${n}`
const link = (deviceId, localPort, n, remotePortId) => ({
  deviceId, localPort, remoteChassisId: mac(n), remoteMac: mac(n), remotePortId, source: 'lldp'
})

// e0 — sw — e1 cabled, e0 ↔ e1 the live VNI 110 tunnel, and e2 (another
// site) a tunnel-only VTEP that e0 peers with on VNI 120.
const devices = [
  { id: 'e0', name: 'Lab-Edge0', type: 'switch', macAddress: mac(1), location: 'lab' },
  { id: 'e1', name: 'Lab-Edge1', type: 'switch', macAddress: mac(2), location: 'lab' },
  { id: 'sw', name: 'sw', type: 'switch', macAddress: mac(3), location: 'lab' },
  { id: 'e2', name: 'Far', type: 'switch', macAddress: mac(5), location: 'far', ipAddress: '10.15.20.30' }
]
const links = [link('e0', '1/1/1', 3, '1/1/1'), link('e0', '1/1/2', 3, '1/1/2'), link('sw', '1/1/3', 2, '1/1/1')]
const states = [
  { deviceId: 'e0', vxlan: parseCxVxlan(require('../../../backend/tests/fixtures/aos-cx-live/vxlan-edge0.json')), vxlanSource: 'AOS-CX REST' },
  { deviceId: 'e1', vxlan: parseCxVxlan(require('../../../backend/tests/fixtures/aos-cx-live/vxlan-edge1.json')), vxlanSource: 'AOS-CX REST' },
  {
    deviceId: 'e2',
    vxlan: makeVxlanSnapshot({
      vteps: [{ iface: 'vxlan1', sourceIp: '10.15.20.30' }],
      vnis: [{ vni: 120, vlan: 120, state: 'operational' }],
      peers: [{ iface: 'vxlan1', origin: 'static', state: 'operational', remoteIp: '10.15.20.20', vnis: [120] }]
    }),
    vxlanSource: 'AOS-CX REST'
  }
]
const graph = buildGraph({ devices, links, states, site: 'lab' })
const positions = layoutTopology(graph.nodes, graph.edges, {})
const roles = vxlanNodeRoles(null, graph.nodes)

describe('scenePlan', () => {
  test('the floor is the 2D layout, centred, in world units', () => {
    const plan = scenePlan(graph, positions)
    const ids = plan.nodes.map((n) => n.id).sort()
    expect(ids).toEqual(['device:e0', 'device:e1', 'device:sw']) // the tunnel-only VTEP waits for the overlay
    const e0 = plan.nodes.find((n) => n.id === 'device:e0')
    const sw = plan.nodes.find((n) => n.id === 'device:sw')
    // Same relative placement as 2D: distance in pixels / UNIT.
    expect(sw.x - e0.x).toBeCloseTo((positions['device:sw'].x - positions['device:e0'].x) / UNIT)
    expect(sw.z - e0.z).toBeCloseTo((positions['device:sw'].y - positions['device:e0'].y) / UNIT)
    const xs = plan.nodes.map((n) => n.x)
    expect(Math.min(...xs) + Math.max(...xs)).toBeCloseTo(0)
    expect(plan.vteps).toEqual([])
    expect(plan.tunnels).toEqual([])
    expect(NODE_SIZE.device.width / UNIT).toBeGreaterThan(4) // a device box fits its 2D footprint
  })

  test('a saved layout moves the floor too', () => {
    const saved = { ...positions, 'device:sw': { x: positions['device:sw'].x + 400, y: positions['device:sw'].y } }
    const a = scenePlan(graph, positions).nodes.find((n) => n.id === 'device:sw')
    const b = scenePlan(graph, saved).nodes.find((n) => n.id === 'device:sw')
    const e0a = scenePlan(graph, positions).nodes.find((n) => n.id === 'device:e0')
    const e0b = scenePlan(graph, saved).nodes.find((n) => n.id === 'device:e0')
    expect((b.x - e0b.x) - (a.x - e0a.x)).toBeCloseTo(400 / UNIT)
  })

  test('parallel links between one pair spread apart', () => {
    const plan = scenePlan(graph, positions)
    const pair = plan.links.filter((l) => [l.source, l.target].sort().join() === 'device:e0,device:sw')
    expect(pair).toHaveLength(2)
    expect(pair[0].a).not.toEqual(pair[1].a)
    expect(pair.every((l) => l.a[1] === FLOOR_TOP)).toBe(true)
  })

  test('VXLAN overlay: VTEP rings above their switches, tunnels as arcs, cabled links faded', () => {
    const plan = scenePlan(graph, positions, { vxlan: true, vxlanRoles: roles })
    const e0 = plan.nodes.find((n) => n.id === 'device:e0')
    const ring = plan.vteps.find((v) => v.nodeId === 'device:e0')
    expect(plan.bounds.overlayY).toBeGreaterThanOrEqual(OVERLAY_Y)
    expect(ring.at).toEqual([e0.x, plan.bounds.overlayY, e0.z])
    expect(ring.from).toEqual([e0.x, FLOOR_TOP, e0.z])
    expect(plan.vteps.map((v) => v.nodeId)).not.toContain('device:sw')
    // The far VTEP joins the plane with the overlay, dimmed (out of scope).
    expect(plan.nodes.find((n) => n.id === 'device:e2')).toMatchObject({ dim: true })
    expect(plan.tunnels.map((t) => t.status).sort()).toEqual(['carried', 'one-sided'])
    const tunnel = plan.tunnels.find((t) => t.status === 'carried')
    expect(tunnel.control[1]).toBeGreaterThan(plan.bounds.overlayY)
    expect(plan.links.every((l) => l.faded)).toBe(true)
    expect(plan.bounds.top).toBe(plan.bounds.overlayY)
  })

  test('a VNI shows only the tunnels that carry it', () => {
    const plan = scenePlan(graph, positions, { vxlan: true, vni: 110, vxlanRoles: roles })
    expect(plan.tunnels).toHaveLength(1)
    expect(plan.tunnels[0].status).toBe('carried')
  })

  test('VLAN overlay styles links like the 2D map', () => {
    const plan = scenePlan(graph, positions, { vlan: 10, vlanRoles: new Map() })
    expect(plan.links.every((l) => l.status === 'unknown')).toBe(true) // no VLAN data on this graph
    expect(plan.nodes.every((n) => n.role === 'unknown')).toBe(true)
  })

  test('an empty graph plans an empty scene', () => {
    expect(scenePlan({ nodes: [], edges: [] }, {})).toMatchObject({ nodes: [], links: [], bounds: { radius: 6 } })
  })
})

describe('hopPoints', () => {
  test('links are straight, tethers vertical, tunnels arc over the plane', () => {
    const plan = scenePlan(graph, positions, { vxlan: true, vni: 110, vxlanRoles: roles })
    const path = tracePath(graph, 'device:e0', 'device:e1', { vni: 110 })
    const [up, tunnel, down] = path.hops.map((h) => hopPoints(plan, h))
    expect(up).toHaveLength(2)
    expect(up[0][0]).toBe(up[1][0])
    expect(up[1][1]).toBe(plan.bounds.overlayY)
    expect(tunnel.length).toBeGreaterThan(2)
    expect(Math.max(...tunnel.map((p) => p[1]))).toBeGreaterThan(plan.bounds.overlayY)
    expect(tunnel[0]).toEqual(up[1])
    expect(down[1][1]).toBeLessThan(plan.bounds.overlayY)
    expect(hopPoints(plan, { kind: 'link', from: 'device:nope', to: 'device:e0' })).toEqual([])
  })
})

describe('VLAN tiers', () => {
  const { makeVlanSnapshot } = require('../../../backend/src/services/topology/vlan-membership.js')
  const vl = (...ids) => ids.map((id) => ({ id, name: `v${id}` }))
  const trunk = (port, untagged, tagged) => ({ port, mode: 'trunk', untagged, tagged })
  // e0 — sw — e1: VLAN 10 runs the whole way and is routed on sw; VLAN 110
  // is on both edges only, joined by the live VNI 110 tunnel.
  const tierDevices = [
    { id: 'e0', name: 'Lab-Edge0', type: 'switch', macAddress: mac(1) },
    { id: 'e1', name: 'Lab-Edge1', type: 'switch', macAddress: mac(2) },
    { id: 'sw', name: 'sw', type: 'switch', macAddress: mac(3) }
  ]
  const tierLinks = [link('e0', '1/1/1', 3, '1/1/1'), link('sw', '1/1/2', 2, '1/1/1')]
  const tierStates = [
    { deviceId: 'e0', status: 'ok', vlans: makeVlanSnapshot({ vlans: vl(1, 10, 110), ports: [trunk('1/1/1', 1, [10])] }), vlanSource: 'AOS-CX REST', vxlan: states[0].vxlan, vxlanSource: 'AOS-CX REST' },
    { deviceId: 'e1', status: 'ok', vlans: makeVlanSnapshot({ vlans: vl(1, 10, 110), ports: [trunk('1/1/1', 1, [10])] }), vlanSource: 'AOS-CX REST', vxlan: states[1].vxlan, vxlanSource: 'AOS-CX REST' },
    { deviceId: 'sw', status: 'ok', vlans: makeVlanSnapshot({ vlans: vl(1, 10), ports: [trunk('1/1/1', 1, [10]), trunk('1/1/2', 1, [10])], routed: [{ vlan: 10 }] }), vlanSource: 'AOS-CX REST' }
  ]
  const g = buildGraph({ devices: tierDevices, links: tierLinks, states: tierStates })
  const pos = layoutTopology(g.nodes, g.edges, {})
  const layer = (plan, vlan) => plan.vlanLayers.find((l) => l.vlan === vlan)

  test('one plane per VLAN, stacked in order, below the VXLAN plane', () => {
    const plan = scenePlan(g, pos, { vlans: [10, 110], vxlan: true, vxlanRoles: vxlanNodeRoles(null, g.nodes) })
    expect(plan.vlanLayers.map((l) => l.vlan)).toEqual([10, 110])
    expect(layer(plan, 10).y).toBeGreaterThan(FLOOR_TOP)
    expect(layer(plan, 110).y).toBeGreaterThan(layer(plan, 10).y)
    expect(plan.bounds.overlayY).toBeGreaterThan(layer(plan, 110).y)
    expect(layer(plan, 10).color).not.toBe(layer(plan, 110).color)
    expect(plan.links.every((l) => l.faded)).toBe(true)
  })

  test('VLAN 10: a pad on every device that carries it, spans where links carry it, routed on sw', () => {
    const plan = scenePlan(g, pos, { vlans: [10] })
    const ten = layer(plan, 10)
    expect(ten.pads.map((p) => p.nodeId).sort()).toEqual(['device:e0', 'device:e1', 'device:sw'])
    expect(ten.pads.find((p) => p.nodeId === 'device:sw').role).toBe('routes')
    expect(ten.spans.map((s) => s.status)).toEqual(['carried', 'carried'])
    expect(ten.spans.every((s) => s.a[1] === ten.y && s.b[1] === ten.y)).toBe(true)
    // One riser per device, to its highest pad.
    expect(plan.risers).toHaveLength(3)
    expect(plan.risers[0].to[1]).toBe(ten.y)
  })

  test('a riser is a segment per tier, in that tier\'s color; a VTEP tether starts at the top pad', () => {
    const plan = scenePlan(g, pos, { vlans: [10, 110], vxlan: true, vxlanRoles: vxlanNodeRoles(null, g.nodes) })
    const e0 = plan.risers.find((r) => r.nodeId === 'device:e0')
    expect(e0.segments.map((s) => s.vlan)).toEqual([10, 110])
    expect(e0.segments[0].from[1]).toBeLessThan(layer(plan, 10).y)
    expect(e0.segments[0].to[1]).toBe(layer(plan, 10).y)
    expect(e0.segments[1]).toMatchObject({ from: e0.segments[0].to, color: layer(plan, 110).color })
    expect(plan.risers.find((r) => r.nodeId === 'device:sw').segments.map((s) => s.vlan)).toEqual([10])
    expect(plan.vteps.find((v) => v.nodeId === 'device:e0').from[1]).toBe(layer(plan, 110).y)
  })

  test('VLAN 110: no span over sw; the tunnel extends it, on its own plane or up to the rings', () => {
    const flat = layer(scenePlan(g, pos, { vlans: [110] }), 110)
    expect(flat.pads.map((p) => p.nodeId).sort()).toEqual(['device:e0', 'device:e1'])
    expect(flat.spans).toEqual([])
    expect(flat.bridges).toHaveLength(1)
    expect(flat.bridges[0]).toMatchObject({ vni: 110, status: 'carried' })
    expect(flat.bridges[0].control[1]).toBeGreaterThan(flat.y)

    const stacked = scenePlan(g, pos, { vlans: [110], vxlan: true, vxlanRoles: vxlanNodeRoles(null, g.nodes) })
    expect(layer(stacked, 110).bridges).toEqual([])
    expect(stacked.joins.map((j) => j.nodeId).sort()).toEqual(['device:e0', 'device:e1'])
    expect(stacked.joins.every((j) => j.a[1] === layer(stacked, 110).y && j.b[1] === stacked.bounds.overlayY)).toBe(true)
    // VLAN 10 has no VNI: no joins from its tier.
    expect(scenePlan(g, pos, { vlans: [10], vxlan: true, vxlanRoles: vxlanNodeRoles(null, g.nodes) }).joins).toEqual([])
  })

  test('edge: a halo where hosts are on the VLAN, a hollow pad where it only passes through', () => {
    // e0's only port with VLAN 10 is its link to sw: transit. Port Identity
    // saw 5 clients in VLAN 110 on e1's 1/1/7, and a watched camera.
    const withEdge = buildGraph({
      devices: tierDevices,
      links: tierLinks,
      states: tierStates,
      edge: {
        clients: [{ deviceId: 'e1', port: '1/1/7', vlan: 110, count: 5 }],
        clientReads: new Set(['e1']),
        watched: [{ id: 'cam', name: 'Camera', switchId: 'e1', port: '1/1/8', vlan: 110 }]
      }
    })
    const plan = scenePlan(withEdge, pos, { vlans: [10, 110] })
    const pad = (vlan, id) => layer(plan, vlan).pads.find((p) => p.nodeId === `device:${id}`)
    expect(pad(10, 'e0')).toMatchObject({ edgeKind: 'transit', edge: null, reach: 0 })
    expect(pad(110, 'e1')).toMatchObject({ edgeKind: 'hosts', edge: { ports: 1, clients: 5, watched: [{ name: 'Camera' }] } })
    expect(pad(110, 'e1').reach).toBeGreaterThan(1)
    expect(pad(110, 'e1').reach).toBeLessThanOrEqual(MAX_REACH)
    expect(reachOf({ ports: 500, clients: 5000, watched: [] })).toBe(MAX_REACH)
    expect(edgeCountText(pad(110, 'e1').edge)).toBe('1 port · 5 clients · 1 watched')
    expect(vlanEdgeSummaryText(withEdge.vlans.find((v) => v.id === 110))).toBe('Reaches hosts on 1 device: 1 edge port, 5 clients, 1 watched')
    expect(vlanEdgeSummaryText(withEdge.vlans.find((v) => v.id === 10))).toBe('No access port or client seen on it')
  })

  test('at most MAX_VLAN_LAYERS tiers; distinct colors', () => {
    expect(scenePlan(g, pos, { vlans: [1, 2, 3, 4, 5, 6, 7, 8] }).vlanLayers).toHaveLength(MAX_VLAN_LAYERS)
    expect(new Set(LAYER_COLORS).size).toBe(LAYER_COLORS.length)
    expect(LAYER_COLORS.length).toBeGreaterThanOrEqual(MAX_VLAN_LAYERS)
  })

  test('a ride on the VLAN 110 tier climbs from its pad to the ring and back', () => {
    const plan = scenePlan(g, pos, { vlans: [110], vxlan: true, vni: 110, vxlanRoles: vxlanNodeRoles(g.vxlan.vnis[0], g.nodes) })
    const path = tracePath(g, 'device:e0', 'device:e1', { vlan: 110, vni: 110, onLayer: true })
    expect(path.hops.map((h) => h.kind)).toEqual(['up', 'up', 'tunnel', 'down', 'down'])
    expect(path.stops).toEqual(['device:e0', 'vlan:110:device:e0', 'vtep:device:e0', 'vtep:device:e1', 'vlan:110:device:e1', 'device:e1'])
    expect(path.hops[0].text).toBe('On VLAN 110 at Lab-Edge0')
    const [onto, up] = path.hops.map((h) => hopPoints(plan, h))
    expect(onto[1][1]).toBeCloseTo(layer(plan, 110).y + 0.4)
    expect(up[1][1]).toBe(plan.bounds.overlayY)
  })

  test('on the VLAN 10 tier the ride crosses links pad to pad; VLAN 110 has no way without its VNI', () => {
    const path = tracePath(g, 'device:e0', 'device:e1', { vlan: 10, onLayer: true })
    expect(path.hops.map((h) => h.kind)).toEqual(['up', 'link', 'link', 'down'])
    expect(path.hops[1]).toMatchObject({ from: 'vlan:10:device:e0', to: 'vlan:10:device:sw' })
    expect(tracePath(g, 'device:e0', 'device:e1', { vlan: 110, onLayer: true }).reason).toMatch(/No path for VLAN 110: it is not carried on the link Lab-Edge0 ↔ sw/)
  })
})
