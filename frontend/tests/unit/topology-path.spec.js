// The 3D map's path ride: a path over collected links only, honoring the
// selected VLAN (only links that carry it) and VNI (tunnels that carry it),
// built on graphs from the backend's own buildGraph.
import { createRequire } from 'node:module'
import { tracePath, PATH_NOTE, pathStpLines, isManagementPort } from '@/models/topology-path'
import { stpBlockText } from '@/models/topology-stp'

const require = createRequire(import.meta.url)
const { buildGraph } = require('../../../backend/src/services/topology/graph.js')
const { makeVlanSnapshot } = require('../../../backend/src/services/topology/vlan-membership.js')
const { parseCxVxlan } = require('../../../backend/src/services/topology/parsers/aos-cx-vxlan.js')

const mac = (n) => `aa:00:00:00:00:0${n}`
const link = (deviceId, localPort, n, remotePortId) => ({
  deviceId, localPort, remoteChassisId: mac(n), remoteMac: mac(n), remotePortId, source: 'lldp'
})
const vl = (...ids) => ids.map((id) => ({ id, name: `v${id}` }))
const trunk = (port, untagged, tagged) => ({ port, mode: 'trunk', untagged, tagged })

describe('tracePath over cabled links', () => {
  // core — sw1 — sw2, sw1 — sw3; VLAN 20 is pruned on sw1 → sw2.
  const devices = [1, 2, 3, 4].map((n) => ({ id: ['core', 'sw1', 'sw2', 'sw3'][n - 1], name: ['core', 'sw1', 'sw2', 'sw3'][n - 1], type: 'switch', macAddress: mac(n) }))
  devices.push({ id: 'lonely', name: 'lonely', type: 'switch', macAddress: mac(9) })
  const links = [link('core', '1/1/1', 2, '1/1/49'), link('sw1', '1/1/1', 3, '1/1/50'), link('sw1', '1/1/2', 4, '1/1/1')]
  const states = [
    { deviceId: 'core', status: 'ok', vlans: makeVlanSnapshot({ vlans: vl(1, 10, 20), ports: [trunk('1/1/1', 1, [10, 20])] }), vlanSource: 'AOS-CX REST' },
    { deviceId: 'sw1', status: 'ok', vlans: makeVlanSnapshot({ vlans: vl(1, 10, 20), ports: [trunk('1/1/49', 1, [10, 20]), trunk('1/1/1', 1, [10])] }), vlanSource: 'AOS-CX REST' },
    { deviceId: 'sw2', status: 'ok', vlans: makeVlanSnapshot({ vlans: vl(1, 10, 20), ports: [trunk('1/1/50', 1, [10, 20])] }), vlanSource: 'AOS-CX REST' }
  ]
  const graph = buildGraph({ devices, links, states })

  test('fewest hops, with real ports, and the not-the-forwarding-path note', () => {
    const path = tracePath(graph, 'device:core', 'device:sw2')
    expect(path.stops).toEqual(['device:core', 'device:sw1', 'device:sw2'])
    expect(path.hops.map((h) => h.kind)).toEqual(['link', 'link'])
    expect(path.hops[0].text).toBe('core 1/1/1 → sw1 1/1/49 (LLDP)')
    expect(path.hops[1].text).toBe('sw1 1/1/1 → sw2 1/1/50 (LLDP)')
    expect(path.note).toBe(PATH_NOTE)
    // The reverse runs the same links the other way.
    expect(tracePath(graph, 'device:sw2', 'device:core').stops).toEqual(['device:sw2', 'device:sw1', 'device:core'])
  })

  test('a VLAN restricts the walk to links that carry it, and says which link stops it', () => {
    expect(tracePath(graph, 'device:core', 'device:sw2', { vlan: 10 }).stops).toHaveLength(3)
    const blocked = tracePath(graph, 'device:core', 'device:sw2', { vlan: 20 })
    expect(blocked.hops).toEqual([])
    expect(blocked.reason).toBe('No path for VLAN 20: it is not allowed on one side of the link sw1 ↔ sw2.')
    // sw3 has no VLAN data: the link to it is unknown, not carried.
    expect(tracePath(graph, 'device:core', 'device:sw3', { vlan: 10 }).reason).toMatch(/has no VLAN data on the link sw1 ↔ sw3/)
  })

  test('no path, same device, unknown device', () => {
    expect(tracePath(graph, 'device:core', 'device:lonely').reason).toBe('No discovered link connects core to lonely.')
    expect(tracePath(graph, 'device:core', 'device:core').reason).toBe('Pick two different devices.')
    expect(tracePath(graph, 'device:core', 'device:nope').reason).toMatch(/isn't on this map/)
    expect(tracePath(graph, 'device:core', null).reason).toMatch(/Pick where/)
  })
})

describe('tracePath through VXLAN tunnels', () => {
  // The live lab pair e0 ↔ e1 (VNI 110), each cabled to sw through sw2: the
  // underlay path is 4 hops, the tunnel 1.
  const devices = [
    { id: 'e0', name: 'Lab-Edge0', type: 'switch', macAddress: mac(1) },
    { id: 'e1', name: 'Lab-Edge1', type: 'switch', macAddress: mac(2) },
    { id: 'sw', name: 'sw', type: 'switch', macAddress: mac(3) },
    { id: 'sw2', name: 'sw2', type: 'switch', macAddress: mac(4) }
  ]
  const links = [link('e0', '1/1/1', 3, '1/1/1'), link('sw', '1/1/2', 4, '1/1/1'), link('sw2', '1/1/3', 2, '1/1/1')]
  const states = [
    { deviceId: 'e0', vxlan: parseCxVxlan(require('../../../backend/tests/fixtures/aos-cx-live/vxlan-edge0.json')), vxlanSource: 'AOS-CX REST' },
    { deviceId: 'e1', vxlan: parseCxVxlan(require('../../../backend/tests/fixtures/aos-cx-live/vxlan-edge1.json')), vxlanSource: 'AOS-CX REST' }
  ]
  const graph = buildGraph({ devices, links, states })

  test('without a VNI the ride stays on the underlay', () => {
    expect(tracePath(graph, 'device:e0', 'device:e1').hops.map((h) => h.kind)).toEqual(['link', 'link', 'link'])
  })

  test('with a VNI it climbs, crosses the tunnel and comes down', () => {
    const path = tracePath(graph, 'device:e0', 'device:e1', { vni: 110 })
    expect(path.hops.map((h) => h.kind)).toEqual(['up', 'tunnel', 'down'])
    expect(path.stops).toEqual(['device:e0', 'vtep:device:e0', 'vtep:device:e1', 'device:e1'])
    expect(path.hops[0].text).toBe('Lab-Edge0 encapsulates VLAN 110 into VNI 110')
    expect(path.hops[1].text).toMatch(/^Tunnel Lab-Edge0 → Lab-Edge1, 10\.15\.20\.20 → \S+ \(VNI 110\)$/)
    expect(path.hops[2].text).toBe('Lab-Edge1 decapsulates VNI 110 onto VLAN 110')
  })

  test('a VNI the tunnel does not carry leaves only the underlay', () => {
    expect(tracePath(graph, 'device:e0', 'device:e1', { vni: 999 }).hops.map((h) => h.kind)).toEqual(['link', 'link', 'link'])
  })

  test('from an underlay switch to a VTEP the tunnel does not help', () => {
    expect(tracePath(graph, 'device:sw', 'device:e1', { vni: 110 }).hops.map((h) => h.kind)).toEqual(['link', 'link'])
  })
})

describe('tracePath and spanning tree', () => {
  // A triangle a — b — c — a; STP (as Port Identity read it) may block c's port toward a.
  const names = ['a', 'b', 'c']
  const devices = names.map((id, i) => ({ id, name: id, type: 'switch', macAddress: mac(i + 1) }))
  const links = [link('a', '1/1/1', 2, '1/1/1'), link('b', '1/1/2', 3, '1/1/1'), link('a', '1/1/3', 3, '1/1/3')]
  const states = names.map((id) => ({
    deviceId: id,
    status: 'ok',
    vlans: makeVlanSnapshot({ vlans: vl(1, 10), ports: ['1/1/1', '1/1/2', '1/1/3'].map((p) => trunk(p, 1, [10])) }),
    vlanSource: 'AOS-CX REST'
  }))
  const readAt = new Date(Date.now() - 20 * 60 * 1000).toISOString()
  const block = (instances) => ({ state: 'blocking', role: 'Alternate', inconsistent: [], instances })
  const stp = (cPorts, { b = true } = {}) => new Map([
    ['a', { readAt, ports: new Map() }],
    ...(b ? [['b', { readAt, ports: new Map() }]] : []),
    ['c', { readAt, ports: new Map(cPorts) }]
  ])
  const graphWith = (stpInput, linkList = links) => buildGraph({ devices, links: linkList, states, stp: stpInput })

  test('nothing blocked: the direct link, and the read time', () => {
    const path = tracePath(graphWith(stp([])), 'device:a', 'device:c')
    expect(path.stops).toEqual(['device:a', 'device:c'])
    expect(path.stp).toEqual({ avoided: [], unread: [], unplaced: [], readAt })
    expect(pathStpLines(path)).toEqual([{ text: 'Spanning tree as read 20 min ago (oldest on the path).', warn: false }])
  })

  test('a link STP blocks is left out, and the ride says what it went around', () => {
    const path = tracePath(graphWith(stp([['1/1/3', block(['mstp,0'])]])), 'device:a', 'device:c')
    expect(path.stops).toEqual(['device:a', 'device:b', 'device:c'])
    expect(path.stp.avoided).toEqual(['c 1/1/3: Alternate'])
    expect(pathStpLines(path)[0]).toEqual({ text: 'Goes around what spanning tree blocks: c 1/1/3: Alternate.', warn: false })
  })

  test('a per-VLAN block counts only for its VLAN', () => {
    const graph = graphWith(stp([['1/1/3', block(['rpvst,10'])]]))
    expect(tracePath(graph, 'device:a', 'device:c').stops).toEqual(['device:a', 'device:c'])
    expect(tracePath(graph, 'device:a', 'device:c', { vlan: 10 }).stops).toEqual(['device:a', 'device:b', 'device:c'])
    expect(tracePath(graph, 'device:a', 'device:c', { vlan: 1 }).stops).toEqual(['device:a', 'device:c'])
  })

  test('an MST instance whose VLANs are not read blocks for every VLAN', () => {
    const graph = graphWith(stp([['1/1/3', block(['MST1'])]]))
    expect(tracePath(graph, 'device:a', 'device:c', { vlan: 1 }).stops).toHaveLength(3)
    expect(stpBlockText(graph.edges.find((e) => e.stp).stp.blocked[0], new Map(graph.nodes.map((n) => [n.id, n]))))
      .toBe("c 1/1/3: Alternate, MST1 (its VLANs aren't read)")
  })

  test('only through blocked links: no forwarding path, naming the block', () => {
    const graph = graphWith(stp([['1/1/3', block([])]]), [links[2]])
    const path = tracePath(graph, 'device:a', 'device:c')
    expect(path.hops).toEqual([])
    expect(path.reason).toBe('No forwarding path: spanning tree blocks c 1/1/3: Alternate.')
  })

  test('a switch whose STP was not read is named, not guessed', () => {
    const path = tracePath(graphWith(stp([['1/1/3', block([])]], { b: false })), 'device:a', 'device:c')
    expect(path.stp.unread).toEqual(['b'])
    expect(pathStpLines(path)).toContainEqual({ text: "Spanning tree not read on b, so a link it blocks there isn't known.", warn: true })
  })

  test('a graph without STP data says nothing about it', () => {
    const path = tracePath(buildGraph({ devices, links, states }), 'device:a', 'device:c')
    expect(path.stops).toHaveLength(2)
    expect(pathStpLines(path)).toEqual([])
  })
})

describe('tracePath and out-of-band management ports', () => {
  // core 1/1/1 — sw1 1/1/49 (data); core 1/1/12 — sw2 mgmt (out of band);
  // sw1 1/1/2 — sw2 1/1/1 (data). As in the lab: Sw-CoreA 1/1/12 to Lab-Edge0 mgmt.
  const devices = ['core', 'sw1', 'sw2'].map((name, i) => ({ id: name, name, type: 'switch', macAddress: mac(i + 1) }))
  const links = [link('core', '1/1/1', 2, '1/1/49'), link('core', '1/1/12', 3, 'mgmt'), link('sw1', '1/1/2', 3, '1/1/1')]
  const graph = buildGraph({ devices, links, states: [] })

  test('a management port link is no data path, even when shorter', () => {
    const path = tracePath(graph, 'device:core', 'device:sw2')
    expect(path.stops).toEqual(['device:core', 'device:sw1', 'device:sw2'])
  })

  test('when only a management port links them, it says so', () => {
    const only = { ...graph, edges: graph.edges.filter((e) => e.sourcePort === '1/1/12' || e.targetPort === '1/1/12') }
    const path = tracePath(only, 'device:core', 'device:sw2')
    expect(path.hops).toEqual([])
    expect(path.reason).toBe('Only an out-of-band management port links core to sw2, and it doesn\'t carry their traffic.')
  })

  test('management port names', () => {
    for (const p of ['mgmt', 'MGMT', 'me0', 'em0', 'fxp0', 'vme']) expect(isManagementPort(p)).toBe(true)
    for (const p of ['1/1/1', 'ge-0/0/0', 'Gi0/1', 'eth0', '', null, undefined]) expect(isManagementPort(p)).toBe(false)
  })
})
