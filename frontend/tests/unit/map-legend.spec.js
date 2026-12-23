// The Network Map's VLAN/VXLAN key minimizes to its title line, at any width,
// and stays the way the user left it.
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
vi.mock('@/components/topology/TopologyCanvas.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/components/topology/TopologyCanvas3D.vue', () => ({ __esModule: true, default: { template: '<div />' } }))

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
