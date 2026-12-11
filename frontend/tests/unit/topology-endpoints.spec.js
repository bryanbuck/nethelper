// Endpoint-to-endpoint path trace: hosts (fleet search results) to hosts or
// map devices, over graphs from the backend's own buildGraph.
import { createRequire } from 'node:module'
import { traceEndpoints, hostEndpoint, hostTitle, vlanForIp, ENDPOINT_NOTE } from '@/models/topology-endpoints'

const require = createRequire(import.meta.url)
const { buildGraph } = require('../../../backend/src/services/topology/graph.js')
const { makeVlanSnapshot } = require('../../../backend/src/services/topology/vlan-membership.js')

const mac = (n) => `aa:00:00:00:00:0${n}`
const link = (deviceId, localPort, n, remotePortId) => ({
  deviceId, localPort, remoteChassisId: mac(n), remoteMac: mac(n), remotePortId, source: 'lldp'
})
const vl = (...ids) => ids.map((id) => ({ id, name: `v${id}` }))
const trunk = (port, tagged) => ({ port, mode: 'trunk', untagged: 1, tagged })
const host = (name, switchId, port, vlan, ip = null) => hostEndpoint({
  mac: `bb:${name.length}0:00:00:00:${port.slice(-1)}${switchId.length}`,
  hostname: name,
  ip,
  vlan,
  port,
  portLabel: port,
  device: { id: switchId, name: switchId }
})

// core routes VLAN 10 and 20; acc1 and acc2 hang off it, acc1 — acc2 also cabled.
//   core(1) — acc1(2), core — acc2(3), acc1 — acc2
function lab({ coreRoutes = [10, 20], extraRouter = false, stp = null } = {}) {
  const ids = ['core', 'acc1', 'acc2', ...(extraRouter ? ['r2'] : [])]
  const devices = ids.map((id, i) => ({ id, name: id, type: 'switch', macAddress: mac(i + 1) }))
  const links = [
    link('core', '1/1/1', 2, '1/1/49'), link('core', '1/1/2', 3, '1/1/49'), link('acc1', '1/1/50', 3, '1/1/50'),
    ...(extraRouter ? [link('acc2', '1/1/51', 4, '1/1/1')] : [])
  ]
  const routed = coreRoutes.map((v) => ({ vlan: v, ip: `10.0.${v}.1/24` }))
  const snap = (ports, r = []) => makeVlanSnapshot({ vlans: vl(1, 10, 20), ports, routed: r })
  const states = [
    { deviceId: 'core', status: 'ok', vlans: snap([trunk('1/1/1', [10, 20]), trunk('1/1/2', [10, 20])], routed) },
    { deviceId: 'acc1', status: 'ok', vlans: snap([trunk('1/1/49', [10, 20]), trunk('1/1/50', [10, 20])]) },
    { deviceId: 'acc2', status: 'ok', vlans: snap([trunk('1/1/49', [10, 20]), trunk('1/1/50', [10, 20]), trunk('1/1/51', [10, 20])]) },
    ...(extraRouter ? [{ deviceId: 'r2', status: 'ok', vlans: snap([trunk('1/1/1', [10, 20])], [{ vlan: 20, ip: '10.0.20.2/24' }]) }] : [])
  ]
  return buildGraph({ devices, links, states, stp })
}

test('a search result becomes an endpoint with a readable title', () => {
  const h = host('printer-3', 'acc1', '1/1/7', 10, '10.0.10.5')
  expect(h).toMatchObject({ kind: 'host', switchId: 'device:acc1', vlan: 10, name: 'printer-3' })
  expect(hostTitle(h)).toBe('printer-3 (10.0.10.5) · acc1 1/1/7')
  // No hostname: the address is the name, said once.
  const bare = hostEndpoint({ mac: 'bb:00:00:00:00:01', ip: '10.0.10.6', vlan: 10, port: '1/1/8', device: { id: 'acc1', name: 'acc1' } })
  expect(hostTitle(bare)).toBe('10.0.10.6 · acc1 1/1/8')
  expect(traceEndpoints(lab(), bare, host('nas', 'acc2', '1/1/9', 10)).hops[0].text).toBe('10.0.10.6 on acc1 1/1/8, VLAN 10')
})

test('same VLAN: attach, the L2 path in the VLAN, attach', () => {
  const path = traceEndpoints(lab(), host('pc', 'acc1', '1/1/7', 10), host('nas', 'acc2', '1/1/9', 10))
  expect(path.hops.map((h) => h.kind)).toEqual(['attach', 'link', 'attach'])
  expect(path.hops[0].text).toBe('pc on acc1 1/1/7, VLAN 10')
  expect(path.hops[1].text).toBe('acc1 1/1/50 → acc2 1/1/50 (LLDP)')
  expect(path.hops[2].text).toBe('acc2 1/1/9 → nas')
  expect(path.stops).toEqual(['device:acc1', 'device:acc1', 'device:acc2', 'device:acc2'])
  expect(path.note).toBe(ENDPOINT_NOTE)
})

test('two hosts on one switch port group: no links, still a path', () => {
  const path = traceEndpoints(lab(), host('pc', 'acc1', '1/1/7', 10), host('phone', 'acc1', '1/1/8', 10))
  expect(path.hops.map((h) => h.kind)).toEqual(['attach', 'attach'])
})

test('other VLANs: through the device that routes both', () => {
  const path = traceEndpoints(lab(), host('pc', 'acc1', '1/1/7', 10), host('srv', 'acc2', '1/1/9', 20))
  expect(path.hops.map((h) => h.kind)).toEqual(['attach', 'link', 'route', 'link', 'attach'])
  expect(path.hops[2].text).toBe('core routes VLAN 10 (10.0.10.1) to VLAN 20 (10.0.20.1)')
  expect(path.stops).toContain('device:core')
})

test('routed by different devices: each side to its router, and the unread gap', () => {
  const graph = lab({ coreRoutes: [10], extraRouter: true })
  const path = traceEndpoints(graph, host('pc', 'acc1', '1/1/7', 10), host('srv', 'acc2', '1/1/9', 20))
  expect(path.gap).toBe(true)
  const kinds = path.hops.map((h) => h.kind)
  expect(kinds[0]).toBe('attach')
  expect(kinds).toContain('gap')
  const gap = path.hops.find((h) => h.kind === 'gap')
  expect(gap).toMatchObject({ from: 'device:core', to: 'device:r2' })
  expect(gap.text).toMatch(/routing tables aren't read/)
})

test('a VLAN nobody routes is said, not guessed', () => {
  const path = traceEndpoints(lab({ coreRoutes: [10] }), host('pc', 'acc1', '1/1/7', 10), host('srv', 'acc2', '1/1/9', 20))
  expect(path.hops).toEqual([])
  expect(path.reason).toMatch(/VLAN 20 isn't routed on any device on this map/)
})

test('a host without a VLAN takes the one whose routed subnet holds its IP', () => {
  const graph = lab()
  expect(vlanForIp(graph, '10.0.20.77')).toBe(20)
  expect(vlanForIp(graph, '192.168.1.1')).toBeNull()
  const path = traceEndpoints(graph, host('pc', 'acc1', '1/1/7', null, '10.0.10.5'), host('nas', 'acc2', '1/1/9', 10))
  expect(path.hops.map((h) => h.kind)).toEqual(['attach', 'link', 'attach'])
  const unknown = traceEndpoints(graph, host('pc', 'acc1', '1/1/7', null, '192.168.1.5'), host('nas', 'acc2', '1/1/9', 10))
  expect(unknown.reason).toMatch(/pc's VLAN isn't known/)
})

test('host to a map device runs in the host\'s VLAN', () => {
  const path = traceEndpoints(lab(), host('pc', 'acc1', '1/1/7', 10), { kind: 'node', id: 'device:core' })
  expect(path.hops.map((h) => h.kind)).toEqual(['attach', 'link'])
})

test('each segment goes around what spanning tree blocks', () => {
  const block = { state: 'blocking', role: 'Alternate', inconsistent: [], instances: ['mstp,0'] }
  const stp = new Map(['core', 'acc1', 'acc2'].map((id) => [id, {
    readAt: new Date().toISOString(),
    ports: new Map(id === 'acc2' ? [['1/1/50', block]] : [])
  }]))
  const path = traceEndpoints(lab({ stp }), host('pc', 'acc1', '1/1/7', 10), host('nas', 'acc2', '1/1/9', 10))
  expect(path.stops).toContain('device:core')
  expect(path.stp.avoided).toEqual(['acc2 1/1/50: Alternate'])
})

test('a host whose switch is not on the map', () => {
  const path = traceEndpoints(lab(), host('pc', 'elsewhere', '1/1/7', 10), host('nas', 'acc2', '1/1/9', 10))
  expect(path.reason).toBe("pc's switch, elsewhere, isn't on this map.")
})

test('two map devices keep the plain trace', () => {
  const path = traceEndpoints(lab(), { kind: 'node', id: 'device:acc1' }, { kind: 'node', id: 'device:acc2' })
  expect(path.stops).toEqual(['device:acc1', 'device:acc2'])
})
