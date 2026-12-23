/**
 * The Network Map's View settings: what is drawn, and how much of it. Kept per
 * browser. Hiding is display only: overlays, counts and Trace path still use
 * the whole graph.
 */
import { DeviceStatus, DeviceType, effectiveStatus } from '@/models/Device'

// Display preferences under this prefix outlive a sign-out (services/api.js).
export const MAP_PREFERENCE_PREFIX = 'nethelper.map'
const STORAGE_KEY = `${MAP_PREFERENCE_PREFIX}View`

export const CARD_STYLES = ['compact', 'standard', 'detailed']

const EVERYTHING = {
  cards: 'standard', portLabels: true, minimap: true, unlinked: true, watched: true, unmanagedGear: true, unmanagedHosts: true, beyond: true
}

// Each preset sets everything but dimOnline, which is a way of looking, not an amount.
export const VIEW_PRESETS = {
  simple: {
    cards: 'compact', portLabels: false, minimap: false, unlinked: false, watched: false, unmanagedGear: true, unmanagedHosts: false, beyond: true
  },
  standard: EVERYTHING,
  detailed: { ...EVERYTHING, cards: 'detailed' }
}

export const DEFAULT_VIEW = { ...EVERYTHING, dimOnline: false }

/** The preset these settings match, or null when they were adjusted. */
export function presetOf(view) {
  return Object.keys(VIEW_PRESETS).find((name) =>
    Object.entries(VIEW_PRESETS[name]).every(([key, value]) => view[key] === value)) || null
}

export function readMapView() {
  const view = { ...DEFAULT_VIEW }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}
    for (const key of Object.keys(view)) if (typeof saved[key] === typeof view[key]) view[key] = saved[key]
  } catch {
    // Storage blocked or unreadable: the defaults
  }
  if (!CARD_STYLES.includes(view.cards)) view.cards = DEFAULT_VIEW.cards
  return view
}

export function writeMapView(view) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(view))
  } catch {
    // Not kept; it still applies until the page is left
  }
}

const HOST_TYPES = ['phone', 'host']

function isShown(node, view, linked) {
  if (node.kind === 'ghost') return HOST_TYPES.includes(node.data.guessedType) ? view.unmanagedHosts : view.unmanagedGear
  if (node.kind !== 'device') return true
  if (node.data.type === DeviceType.ENDPOINT && !view.watched) return false
  return view.unlinked || linked.has(node.id)
}

/**
 * The graph without what the view hides. A device linked only to something
 * hidden still counts as linked, as does one with a VXLAN tunnel or a line to
 * a cloud (`beyond`, models/topology-beyond.js).
 */
export function visibleGraph(graph, view) {
  const beyond = view.beyond ? graph.beyond : null
  const linked = new Set([...(graph.edges || []), ...(graph.vxlan?.tunnels || []), ...(beyond?.edges || [])].flatMap((e) => [e.source, e.target]))
  const nodes = graph.nodes.filter((n) => isShown(n, view, linked))
  if (nodes.length === graph.nodes.length) return view.beyond || !graph.beyond ? graph : { ...graph, beyond: null }
  const ids = new Set(nodes.map((n) => n.id))
  const drawn = (e) => ids.has(e.source) && ids.has(e.target)
  return {
    ...graph,
    nodes,
    edges: graph.edges.filter(drawn),
    ...(graph.vxlan && { vxlan: { ...graph.vxlan, tunnels: (graph.vxlan.tunnels || []).filter(drawn) } }),
    beyond: beyond && visibleBeyond(beyond, ids)
  }
}

/** Lines to devices still drawn, and the clouds and gateways they leave from; a drawn cloud with no lines at all stays. */
function visibleBeyond({ nodes, edges }, ids) {
  const own = new Set(nodes.map((n) => n.id))
  const toDevices = edges.filter((e) => ids.has(e.target) && (own.has(e.source) || ids.has(e.source)))
  const hops = new Set(toDevices.map((e) => e.source))
  const lines = edges.filter((e) => toDevices.includes(e) || (own.has(e.target) && hops.has(e.target)))
  const used = new Set(lines.map((e) => e.source))
  const had = new Set(edges.map((e) => e.source))
  return { nodes: nodes.filter((n) => used.has(n.id) || !had.has(n.id)), edges: lines }
}

/** How many nodes the view hides, and how many of those are offline or in warning. */
export function hiddenSummary(graph, visible) {
  const ids = new Set(visible.nodes.map((n) => n.id))
  const hidden = graph.nodes.filter((n) => !ids.has(n.id) && !n.data.tunnelOnly)
  const problems = hidden.filter((n) => n.kind === 'device'
    && [DeviceStatus.OFFLINE, DeviceStatus.WARNING].includes(effectiveStatus(n.data)))
  return { count: hidden.length, problems: problems.length }
}
