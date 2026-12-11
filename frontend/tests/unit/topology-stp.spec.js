// Spanning tree on the map's links: one rule (models/topology-stp.js) for the
// Trace path, the 2D canvas and the 3D scene plan, on graphs from the
// backend's own buildGraph.
import { createRequire } from 'node:module'
import { edgeStpBlocked, edgeStpState, stpBlockedEnds, stpEdgeLabel, stpBlockText } from '@/models/topology-stp'
import { scenePlan } from '@/utils/topology3d'
import { layoutTopology } from '@/utils/topologyLayout'

const require = createRequire(import.meta.url)
const { buildGraph } = require('../../../backend/src/services/topology/graph.js')
const { makeVlanSnapshot } = require('../../../backend/src/services/topology/vlan-membership.js')

const mac = (n) => `aa:00:00:00:00:0${n}`
const link = (deviceId, localPort, n, remotePortId) => ({
  deviceId, localPort, remoteChassisId: mac(n), remoteMac: mac(n), remotePortId, source: 'lldp'
})
const vl = (...ids) => ids.map((id) => ({ id, name: `v${id}` }))
const trunk = (port, untagged, tagged) => ({ port, mode: 'trunk', untagged, tagged })

// A triangle a — b — c — a; STP may block c's port 1/1/3 toward a.
const names = ['a', 'b', 'c']
const devices = names.map((id, i) => ({ id, name: id, type: 'switch', macAddress: mac(i + 1) }))
const links = [link('a', '1/1/1', 2, '1/1/1'), link('b', '1/1/2', 3, '1/1/1'), link('a', '1/1/3', 3, '1/1/3')]
const states = names.map((id) => ({
  deviceId: id,
  status: 'ok',
  vlans: makeVlanSnapshot({ vlans: vl(1, 10, 20), ports: ['1/1/1', '1/1/2', '1/1/3'].map((p) => trunk(p, 1, [10, 20])) }),
  vlanSource: 'AOS-CX REST'
}))
const readAt = new Date().toISOString()
const block = (instances) => ({ state: 'blocking', role: 'Alternate', inconsistent: [], instances })
const graphWith = (instances) => buildGraph({
  devices,
  links,
  states,
  stp: new Map(names.map((id) => [id, { readAt, ports: new Map(id === 'c' && instances ? [['1/1/3', block(instances)]] : []) }]))
})
const blockedEdge = (g) => g.edges.find((e) => e.stp)

describe('edge STP state', () => {
  test('a block on the CIST covers every view', () => {
    const e = blockedEdge(graphWith(['mstp,0']))
    expect(edgeStpBlocked(e)).toBe(true)
    expect(edgeStpState(e)).toBe('blocked')
    expect(edgeStpState(e, 10)).toBe('blocked')
    expect(stpBlockedEnds(e)).toEqual(['device:c'])
    expect(stpEdgeLabel('blocked', e)).toBe('STP blocked')
  })

  test('a per-VLAN block is partial without a VLAN, blocked only for its VLAN', () => {
    const e = blockedEdge(graphWith(['rpvst,10']))
    expect(edgeStpBlocked(e)).toBe(false)
    expect(edgeStpState(e)).toBe('partial')
    expect(stpEdgeLabel('partial', e)).toBe('STP blocks VLAN 10')
    expect(edgeStpState(e, 10)).toBe('blocked')
    expect(edgeStpState(e, 20)).toBe(null)
  })

  test('an MST instance whose VLANs are unknown counts as blocked', () => {
    const e = blockedEdge(graphWith(['MST1']))
    expect(edgeStpState(e)).toBe('blocked')
    expect(stpBlockText(e.stp.blocked[0], new Map(graphWith(['MST1']).nodes.map((n) => [n.id, n]))))
      .toBe("c 1/1/3: Alternate, MST1 (its VLANs aren't read)")
  })

  test('no STP on the link: nothing to draw', () => {
    const g = graphWith(null)
    expect(g.edges.every((e) => edgeStpState(e) === null)).toBe(true)
    expect(stpEdgeLabel(null, g.edges[0])).toBe('')
  })
})

describe('scenePlan and spanning tree', () => {
  const planOf = (g, options) => scenePlan(g, layoutTopology(g.nodes, g.edges, {}), options)

  test('a blocked floor link carries a collar a quarter of the way in from the blocked end', () => {
    const g = graphWith(['mstp,0'])
    const plan = planOf(g)
    const e = blockedEdge(g)
    const l = plan.links.find((x) => x.id === e.id)
    expect(l.stp).toBe('blocked')
    expect(l.stops).toHaveLength(1)
    const [from, to] = e.source === 'device:c' ? [l.a, l.b] : [l.b, l.a]
    expect(l.stops[0].node).toBe('device:c')
    expect(l.stops[0].toward).toEqual(to)
    l.stops[0].at.forEach((v, i) => expect(v).toBeCloseTo(from[i] + (to[i] - from[i]) * 0.25))
    expect(plan.links.filter((x) => x.id !== e.id).every((x) => x.stp === null && x.stops.length === 0)).toBe(true)
  })

  test('a per-VLAN block: partial on the floor, blocked only on that VLAN\'s tier', () => {
    const g = graphWith(['rpvst,10'])
    const plan = planOf(g, { vlans: [10, 20] })
    const e = blockedEdge(g)
    expect(plan.links.find((x) => x.id === e.id).stp).toBe('partial')
    const span = (vlan) => plan.vlanLayers.find((x) => x.vlan === vlan).spans.find((s) => s.edgeId === e.id)
    expect(span(10).blocked).toBe(true)
    expect(span(10).stops).toHaveLength(1)
    expect(span(10).stops[0].at[1]).toBe(span(10).a[1]) // on the tier, not the floor
    expect(span(20).blocked).toBe(false)
    expect(span(20).stops).toEqual([])
  })

  test('the VXLAN view leaves STP off the floor', () => {
    const plan = planOf(graphWith(['mstp,0']), { vxlan: true })
    expect(plan.links.every((x) => x.stp === null)).toBe(true)
  })
})
