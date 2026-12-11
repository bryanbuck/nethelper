// The 3D map's path ride: a path over collected links only, honoring the
// selected VLAN (only links that carry it) and VNI (tunnels that carry it),
// built on graphs from the backend's own buildGraph.
import { createRequire } from 'node:module'
import { tracePath, PATH_NOTE } from '@/models/topology-path'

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
