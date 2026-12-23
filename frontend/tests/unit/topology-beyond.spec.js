// The Internet and other clouds beyond the gateways: wording, view setting, placement, 3D plan, and the dialog.
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { beyondLabel, beyondShifts, beyondText, defaultRouteText } from '@/models/topology-beyond'
import { DEFAULT_VIEW, VIEW_PRESETS, presetOf, readMapView, visibleGraph, hiddenSummary } from '@/models/topology-view'
import { layoutTopology, placeClouds, NODE_SIZE } from '@/utils/topologyLayout'
import { scenePlan } from '@/utils/topology3d'
import { tracePath } from '@/models/topology-path'
import topologyService from '@/services/topology.service'
import MapCloudDialog from '@/components/topology/MapCloudDialog.vue'

// jsdom has none; the Save button's spinner uses it.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const device = (id, data = {}) => ({ id, kind: 'device', data: { name: id, type: 'switch', managementMode: 'direct', pingStatus: 'online', ...data } })
const cloud = (id, data = {}) => ({ id, kind: 'cloud', data: { name: id, cloud: 'internet', manual: false, ...data } })
const uplink = (target, name, extra = {}) => ({ id: `b:${target}:${name}`, source: 'cloud:internet', target, how: 'uplink', name, kind: 'internet', up: true, ...extra })
const graph = {
  nodes: [device('device:gw1'), device('device:gw2'), device('device:sw')],
  edges: [{ id: 'l1', source: 'device:gw1', target: 'device:sw', protocols: ['lldp'] }],
  beyond: {
    nodes: [cloud('cloud:internet'), cloud('cloud:x', { manual: true, cloudId: 'x' })],
    edges: [uplink('device:gw1', 'wan0'), uplink('device:gw1', 'wan1', { up: false }), uplink('device:gw2', 'wan0')]
  }
}

describe('wording', () => {
  test.each([
    [{ how: 'uplink', name: 'wan0', kind: 'internet', up: true }, 'wan0'],
    [{ how: 'uplink', name: 'wan1', kind: 'lte', up: false }, 'wan1 · LTE · down'],
    [{ how: 'uplink', name: 'wan1_inet_lte', kind: 'lte', up: null }, 'wan1_inet_lte'],
    [{ how: 'route', nextHop: '10.0.0.1' }, 'via 10.0.0.1'],
    [{ how: 'route', nextHop: null }, ''],
    [{ how: 'route', target: 'hop:|10.0.0.1', nextHop: '10.0.0.1' }, ''],
    [{ how: 'hop', nextHop: '10.0.0.1', interface: 'vlan252', port: null }, 'vlan252'],
    [{ how: 'hop', nextHop: '10.0.0.1', interface: 'vlan252', port: '1/1/51' }, '1/1/51'],
    [{ how: 'manual', name: null }, '']
  ])('%o is labelled "%s"', (line, text) => expect(beyondLabel(line)).toBe(text))

  test('a worked-out line says so, a read one names its source', () => {
    expect(beyondText({ how: 'route', nextHop: '10.0.0.1', usedBy: [{}, {}] })).toMatch(/^Worked out: the default route of 2 devices goes to 10\.0\.0\.1/)
    expect(beyondText({ how: 'uplink', up: false, kind: 'lte' }, { source: 'Central' })).toBe('WAN uplink (LTE), down, reported by Central.')
  })

  test('a default route names its router, both when two hold the address, or that it is not in the inventory', () => {
    const route = { vrf: 'default', nextHop: '10.0.0.1', interface: 'vlan10' }
    expect(defaultRouteText({ ...route, via: [{ name: 'Core' }] })).toBe('via Core, 10.0.0.1 (vlan10)')
    expect(defaultRouteText({ ...route, vrf: 'guest', via: [{ name: 'A' }, { name: 'B' }] })).toBe('VRF guest: 10.0.0.1 (vlan10), held by A and B')
    expect(defaultRouteText({ ...route, via: [] })).toBe('10.0.0.1 (vlan10), not in inventory')
  })
})

describe('the view setting', () => {
  beforeEach(() => localStorage.clear())

  test('on by default, in every preset, and for settings saved before it existed', () => {
    expect(Object.values(VIEW_PRESETS).every((p) => p.beyond)).toBe(true)
    const { beyond: _, ...older } = VIEW_PRESETS.simple
    localStorage.setItem('nethelper.mapView', JSON.stringify(older))
    expect(presetOf(readMapView())).toBe('simple')
  })

  test('off hides the clouds only, and they are not counted as hidden devices', () => {
    const shown = visibleGraph(graph, { ...DEFAULT_VIEW, beyond: false })
    expect(shown.beyond).toBe(null)
    expect(shown.nodes).toBe(graph.nodes)
    expect(hiddenSummary(graph, shown).count).toBe(0)
    expect(visibleGraph(graph, DEFAULT_VIEW)).toBe(graph)
  })

  test('a line to a cloud counts as a link; a line goes with its device, a cloud with its last line', () => {
    const lonely = { ...graph, nodes: [...graph.nodes, device('device:alone')] }
    const names = (view) => visibleGraph(lonely, { ...DEFAULT_VIEW, unlinked: false, ...view }).nodes.map((n) => n.id)
    expect(names({})).toContain('device:gw2')
    expect(names({ beyond: false })).not.toContain('device:gw2')

    const ghost = { id: 'ghost:fw', kind: 'ghost', data: { guessedType: 'gateway' } }
    const viaGhost = { ...graph, nodes: [...graph.nodes, ghost], beyond: { nodes: graph.beyond.nodes, edges: [uplink('ghost:fw', 'wan')] } }
    const shown = visibleGraph(viaGhost, { ...DEFAULT_VIEW, unmanagedGear: false })
    expect(shown.beyond.edges).toEqual([])
    // One drawn by hand with nothing left to connect to stays, to be fixed or deleted.
    expect(shown.beyond.nodes.map((n) => n.id)).toEqual(['cloud:x'])
  })
})

describe('placement', () => {
  it('runs a gateway\'s uplinks side by side, so a down one never hides one that is up', () => {
    const shifts = beyondShifts([
      { id: 'a', source: 'cloud:internet', target: 'device:gw1' },
      { id: 'b', source: 'cloud:internet', target: 'device:gw1' },
      { id: 'c', source: 'cloud:internet', target: 'device:gw2' }
    ])
    expect(shifts.get('a')).toEqual({ shift: -25, labelShift: -14 })
    expect(shifts.get('b')).toEqual({ shift: 25, labelShift: 14 })
    expect(shifts.get('c').shift).toBeCloseTo(0)
  })

  const positions = layoutTopology(graph.nodes, graph.edges)

  test('a row above everything, side by side, moving no device', () => {
    const placed = placeClouds(graph.beyond, positions)
    const top = Math.min(...Object.values(positions).map((p) => p.y))
    const [a, b] = Object.values(placed).sort((p, q) => p.x - q.x)
    for (const p of [a, b]) expect(p.y + NODE_SIZE.cloud.height).toBeLessThan(top)
    expect(b.x - a.x).toBeGreaterThan(NODE_SIZE.cloud.width)
    expect(layoutTopology(graph.nodes, graph.edges)).toEqual(positions)
  })

  test('a saved place wins; no clouds, no places', () => {
    expect(placeClouds(graph.beyond, positions, { 'cloud:x': { x: 7, y: 8 } })['cloud:x']).toEqual({ x: 7, y: 8 })
    expect(placeClouds(null, positions)).toEqual({})
  })
})

describe('a gateway that is nowhere on the map', () => {
  const hop = { id: 'hop:|10.0.0.1', kind: 'hop', data: { name: '10.0.0.1', usedBy: [] } }
  const lines = [
    { id: 'r', source: 'cloud:internet', target: hop.id, how: 'route', nextHop: '10.0.0.1' },
    { id: 'h', source: hop.id, target: 'device:sw', how: 'hop', nextHop: '10.0.0.1', interface: 'vlan252', port: null }
  ]
  const withHop = { ...graph, beyond: { nodes: [cloud('cloud:internet'), hop], edges: lines } }

  test('sits between its cloud and the devices, in a row of its own', () => {
    const positions = layoutTopology(graph.nodes, graph.edges)
    const placed = placeClouds(withHop.beyond, positions)
    const top = Math.min(...Object.values(positions).map((p) => p.y))
    expect(placed[hop.id].y + NODE_SIZE.hop.height).toBeLessThan(top)
    expect(placed['cloud:internet'].y + NODE_SIZE.cloud.height).toBeLessThan(placed[hop.id].y)
    // Centered over each other.
    expect(placed['cloud:internet'].x + NODE_SIZE.cloud.width / 2).toBeCloseTo(placed[hop.id].x + NODE_SIZE.hop.width / 2, -1)
  })

  test('goes, with its cloud, when the device it serves is hidden', () => {
    const nodes = [...graph.nodes, { id: 'ghost:x', kind: 'ghost', data: { guessedType: 'switch' } }]
    const hiding = { ...DEFAULT_VIEW, unmanagedGear: false }
    expect(visibleGraph({ ...withHop, nodes }, hiding).beyond).toEqual(withHop.beyond)
    const onGhost = { ...withHop, nodes, beyond: { ...withHop.beyond, edges: [lines[0], { ...lines[1], target: 'ghost:x' }] } }
    expect(visibleGraph(onGhost, hiding).beyond).toEqual({ nodes: [], edges: [] })
  })

  test('3D draws it; Trace path cannot use it', () => {
    const positions = layoutTopology(graph.nodes, graph.edges)
    const plan = scenePlan(withHop, { ...positions, ...placeClouds(withHop.beyond, positions) })
    expect(plan.nodes.map((n) => n.kind)).toContain('hop')
    expect(plan.beyond.map((l) => l.dashed)).toEqual([true, false])
    expect(tracePath(withHop, hop.id, 'device:sw').hops || []).toEqual([])
  })
})

test('3D: clouds are floor nodes and their lines stay out of the links and tiers', () => {
  const positions = layoutTopology(graph.nodes, graph.edges)
  const plan = scenePlan(graph, { ...positions, ...placeClouds(graph.beyond, positions) }, { vlans: [10] })
  expect(plan.nodes.filter((n) => n.kind === 'cloud')).toHaveLength(2)
  expect(plan.links.map((l) => l.id)).toEqual(['l1'])
  expect(plan.beyond.map((l) => l.down)).toEqual([false, true, false])
  // Two uplinks of one gateway don't lie on top of each other.
  expect(plan.beyond[0].b).not.toEqual(plan.beyond[1].b)
  expect(scenePlan({ nodes: graph.nodes, edges: [] }, positions).beyond).toEqual([])
})

test('Trace path never goes through the Internet', () => {
  expect(tracePath(graph, 'device:gw1', 'device:sw').hops).toHaveLength(1)
  expect(tracePath(graph, 'device:gw1', 'device:gw2').hops || []).toEqual([])
})

describe('drawing a cloud', () => {
  let wrapper
  const open = async (props) => {
    setActivePinia(createPinia())
    vi.spyOn(topologyService, 'getGraph').mockResolvedValue({ data: graph })
    wrapper = mount(MapCloudDialog, {
      props: { modelValue: true, items: [{ value: 'device:gw1', title: 'gw1' }], ...props },
      global: { plugins: [createVuetify({ components, directives })], stubs: { VDialog: { template: '<div><slot /></div>' } } }
    })
    await flushPromises()
  }
  const button = (text) => wrapper.findAll('button').find((b) => b.text().includes(text))
  afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks() })

  test('new, from a device: saved with its line once it has a name', async () => {
    const save = vi.spyOn(topologyService, 'saveCloud').mockResolvedValue({})
    await open({ from: 'device:gw1' })
    expect(button('Save').attributes('disabled')).toBeDefined()
    await wrapper.find('input').setValue(' Comcast ')
    await button('Save').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith(null, { name: 'Comcast', kind: 'internet', links: [{ node: 'device:gw1', label: null }] })
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  test('editing keeps a line whose device is not on this map; deleting asks once more', async () => {
    const save = vi.spyOn(topologyService, 'saveCloud').mockResolvedValue({})
    const remove = vi.spyOn(topologyService, 'deleteCloud').mockResolvedValue({})
    const links = [{ node: 'device:gw1', label: 'fiber' }, { node: 'device:elsewhere', label: null }]
    await open({ cloud: cloud('cloud:x', { name: 'MPLS', cloud: 'mpls', manual: true, cloudId: 'x', links }) })
    await button('Save').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('x', { name: 'MPLS', kind: 'mpls', links })
    await button('Delete').trigger('click')
    expect(remove).not.toHaveBeenCalled()
    await button('Delete it for everyone?').trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('x')
  })
})
