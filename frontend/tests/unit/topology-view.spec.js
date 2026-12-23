// The Network Map's View settings: presets, what each option hides, storage.
import { VIEW_PRESETS, DEFAULT_VIEW, presetOf, readMapView, writeMapView, visibleGraph, hiddenSummary } from '@/models/topology-view'

const device = (id, data = {}) => ({ id, kind: 'device', data: { type: 'switch', managementMode: 'direct', pingStatus: 'online', ...data } })
const ghost = (id, guessedType) => ({ id, kind: 'ghost', data: { guessedType } })
const graph = {
  nodes: [
    device('core'), device('access'), device('edge'), device('vtep'),
    device('alone', { pingStatus: 'offline' }), device('printer', { type: 'endpoint' }),
    ghost('phone', 'phone'), ghost('isp', 'unknown')
  ],
  edges: [{ source: 'core', target: 'access' }, { source: 'access', target: 'phone' }, { source: 'edge', target: 'phone' }, { source: 'core', target: 'isp' }],
  vxlan: { tunnels: [{ source: 'core', target: 'vtep' }], vnis: [], unresolved: [] }
}
const ids = (view) => visibleGraph(graph, { ...DEFAULT_VIEW, ...view }).nodes.map((n) => n.id)

beforeEach(() => localStorage.clear())

test('the defaults hide nothing and are the Standard preset', () => {
  expect(visibleGraph(graph, DEFAULT_VIEW)).toBe(graph)
  expect(presetOf(DEFAULT_VIEW)).toBe('standard')
})

test.each([
  ['unlinked', ['alone', 'printer']],
  ['watched', ['printer']],
  ['unmanagedHosts', ['phone']],
  ['unmanagedGear', ['isp']]
])('without %s', (key, gone) => {
  const shown = ids({ [key]: false })
  expect(graph.nodes.map((n) => n.id).filter((id) => !shown.includes(id))).toEqual(gone)
})

test('a link goes with either of its ends', () => {
  const shown = visibleGraph(graph, { ...DEFAULT_VIEW, unmanagedHosts: false })
  expect(shown.edges).toHaveLength(2)
  expect(shown.vxlan.tunnels).toHaveLength(1)
})

test('counts what is hidden, and the problems among it', () => {
  expect(hiddenSummary(graph, visibleGraph(graph, { ...DEFAULT_VIEW, unlinked: false }))).toEqual({ count: 2, problems: 1 })
})

test('presets: fading is apart from them, an adjusted view matches none', () => {
  expect(presetOf({ ...DEFAULT_VIEW, ...VIEW_PRESETS.simple, dimOnline: true })).toBe('simple')
  expect(presetOf({ ...DEFAULT_VIEW, minimap: false })).toBe(null)
})

test('kept in the browser; unreadable or unknown values fall back', () => {
  writeMapView({ ...DEFAULT_VIEW, cards: 'compact', portLabels: false })
  expect(readMapView()).toMatchObject({ cards: 'compact', portLabels: false })
  localStorage.setItem('nethelper.mapView', JSON.stringify({ cards: 'huge', minimap: 'no', extra: 1 }))
  expect(readMapView()).toEqual(DEFAULT_VIEW)
  localStorage.setItem('nethelper.mapView', '{')
  expect(readMapView()).toEqual(DEFAULT_VIEW)
})
