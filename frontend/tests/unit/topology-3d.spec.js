// The 3D map's scene plan: the floor is the 2D layout, VTEPs and tunnels go
// on the overlay plane, and styles come from the same overlay models as 2D.
import { createRequire } from 'node:module'
import { scenePlan, hopPoints, UNIT, OVERLAY_Y, FLOOR_TOP } from '@/utils/topology3d'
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
