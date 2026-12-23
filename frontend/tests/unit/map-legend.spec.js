// The Network Map's VLAN/VXLAN key minimizes to its title line, at any width,
// and stays the way the user left it. Saving a layout keeps hidden devices' places.
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'

const { query } = vi.hoisted(() => ({ query: {} }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal()),
  useRoute: () => ({ query, params: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(() => Promise.resolve()) })
}))
// The real one opens a socket.
vi.mock('@/composables/useWebSocket', () => ({ useWebSocket: () => ({}) }))
vi.mock('@/components/topology/TopologyCanvas.vue', () => ({ default: { name: 'CanvasStub', props: ['graph', 'savedPositions'], emits: ['moved'], template: '<div />' } }))
vi.mock('@/components/topology/TopologyCanvas3D.vue', () => ({ __esModule: true, default: { template: '<div />' } }))

import { useAuthStore } from '@/stores/auth'
import topologyService from '@/services/topology.service'
import NetworkMapView from '@/views/topology/NetworkMapView.vue'

const device = (id) => ({ id, kind: 'device', data: { name: id, pingStatus: 'online' } })
const graph = {
  nodes: [device('device:a'), device('device:b')],
  edges: [{ id: 'l1', source: 'device:a', target: 'device:b', data: {} }],
  sites: [],
  vlans: [],
  vxlan: { tunnels: [], vnis: [], unresolved: [] },
  stats: {}
}

// jsdom has none; the Save button's spinner uses it.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

let wrapper
async function open(width, params) {
  Object.keys(query).forEach((k) => delete query[k])
  Object.assign(query, params)
  window.innerWidth = width
  setActivePinia(createPinia())
  wrapper = mount(NetworkMapView, {
    global: { plugins: [createVuetify({ components, directives })], stubs: { 'router-link': true, VNavigationDrawer: true } }
  })
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(topologyService, 'getGraph').mockResolvedValue({ success: true, data: graph })
  vi.spyOn(topologyService, 'getLayout').mockResolvedValue({ success: true, data: { positions: {} } })
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks() })

const legend = () => wrapper.find('.map-legend')
const toggle = () => wrapper.find('.legend-toggle')

test.each([
  ['VLAN', { vlan: '10' }, 'VLAN 10', 'carried'],
  ['VXLAN', { overlay: 'vxlan' }, 'VXLAN tunnels', 'one side only'],
  ['3D layers', { view: '3d', vlans: '10' }, 'Layers', 'routed']
])('%s key: open on a desktop, minimizes to its title', async (_, params, title, body) => {
  await open(1280, params)
  expect(legend().text()).toContain(body)
  expect(toggle().attributes('aria-expanded')).toBe('true')
  await toggle().trigger('click')
  expect(legend().text()).toBe(title)
  expect(toggle().attributes('aria-expanded')).toBe('false')
})

test('stays minimized on the next visit', async () => {
  await open(1280, { vlan: '10' })
  await toggle().trigger('click')
  wrapper.unmount()
  await open(1280, { overlay: 'vxlan' })
  expect(legend().text()).toBe('VXLAN tunnels')
})

test('starts minimized on a phone, and opens', async () => {
  await open(390, { vlan: '10' })
  expect(legend().text()).toBe('VLAN 10')
  await toggle().trigger('click')
  expect(legend().text()).toContain('carried')
})

test('saving a layout keeps the places of devices the view hides', async () => {
  localStorage.setItem('nethelper.mapView', JSON.stringify({ watched: false }))
  const printer = { id: 'device:p', kind: 'device', data: { name: 'p', type: 'endpoint' } }
  topologyService.getGraph.mockResolvedValue({ success: true, data: { ...graph, nodes: [...graph.nodes, printer] } })
  topologyService.getLayout.mockResolvedValue({ success: true, data: { positions: { 'device:p': { x: 7, y: 8 }, 'device:gone': { x: 1, y: 1 } } } })
  const save = vi.spyOn(topologyService, 'saveLayout').mockImplementation(async (_, positions) => ({ success: true, data: { positions } }))
  await open(1280, {})
  useAuthStore().user = { id: 'u', role: 'admin' }
  await flushPromises()
  const canvas = wrapper.findComponent({ name: 'CanvasStub' })
  expect(canvas.props('graph').nodes.map((n) => n.id)).toEqual(['device:a', 'device:b'])
  canvas.vm.$emit('moved', { 'device:a': { x: 1, y: 2 }, 'device:b': { x: 3, y: 4 } })
  await flushPromises()
  await wrapper.find('button[aria-label="Save layout"]').trigger('click')
  expect(save.mock.calls[0][1]).toEqual({ 'device:p': { x: 7, y: 8 }, 'device:a': { x: 1, y: 2 }, 'device:b': { x: 3, y: 4 } })
})

test.each([
  [1600, true, true],
  [1024, true, false],
  [500, false, false]
])('toolbar at %ipx: fields shown %s, button labels %s', async (width, fields, labels) => {
  await open(width, {})
  expect(wrapper.find('.map-options-toggle').exists()).toBe(!fields)
  expect(wrapper.find('.map-field-site').element.style.display).toBe(fields ? '' : 'none')
  expect(wrapper.find('.map-toolbar').text().includes('Changes')).toBe(labels)
})
