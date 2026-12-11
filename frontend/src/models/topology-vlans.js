/**
 * Network Map VLAN overlay: how a selected VLAN shows on each edge and node.
 * The server computes per-edge `vlans` ({ carried, pruned, native, known })
 * and the per-VLAN list (`graph.vlans`: devices, routedOn, islands); this
 * turns them into display states. `edgeVlanStatus` mirrors the backend's
 * `edgeStatus` (services/topology/vlan-analysis.js; parity-tested).
 */

/** Does a node's device carry `vlan`? true | false | null (no VLAN data). */
export function nodeHasVlan(node, vlan) {
  const ids = node?.data?.vlans?.ids
  if (!node?.data?.vlans?.source || !Array.isArray(ids)) return null
  return ids.includes(vlan)
}

/** carried | pruned | absent | unknown */
export function edgeVlanStatus(edge, vlan, nodesById) {
  const v = edge?.vlans
  if (!v) return 'unknown'
  if (v.carried.includes(vlan)) return 'carried'
  if (v.pruned.some((p) => p.vlan === vlan)) return 'pruned'
  const ends = [edge.source, edge.target]
  if (ends.some((id) => nodeHasVlan(nodesById.get(id), vlan) === false)) return 'absent'
  if (ends.every((id) => v.known?.[id])) return 'absent'
  return 'unknown'
}

/** The link's problems regardless of VLAN: pruned VLANs and a native mismatch. */
export function edgeMismatch(edge) {
  const v = edge?.vlans
  if (!v || (!v.pruned.length && !v.native)) return null
  return { pruned: v.pruned, native: v.native }
}

/**
 * Per-node role for the selected VLAN: routes | island | carries | absent | unknown.
 * @returns {Map<string, string>}
 */
export function vlanNodeRoles(entry, nodes) {
  const roles = new Map()
  if (!entry) return roles
  const routed = new Set(entry.routedOn)
  const island = new Set(entry.islands.flat())
  const carries = new Set(entry.devices)
  for (const node of nodes) {
    if (routed.has(node.id)) roles.set(node.id, 'routes')
    else if (island.has(node.id)) roles.set(node.id, 'island')
    else if (carries.has(node.id)) roles.set(node.id, 'carries')
    else roles.set(node.id, nodeHasVlan(node, entry.id) === false ? 'absent' : 'unknown')
  }
  return roles
}

export function vlanTitle(entry) {
  if (!entry) return ''
  return entry.names.length ? `${entry.id} · ${entry.names.join(' / ')}` : `VLAN ${entry.id}`
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/** One-line summary for the legend. */
export function vlanSummaryText(entry) {
  if (!entry) return ''
  const parts = [`Carried by ${plural(entry.devices.length, 'device')}`]
  parts.push(entry.routedOn.length ? `routed on ${plural(entry.routedOn.length, 'device')}` : 'not routed on any device we read')
  const cut = entry.islands.reduce((n, group) => n + group.length, 0)
  if (cut) parts.push(`${plural(cut, 'device')} with no L2 path to a gateway`)
  return parts.join(', ')
}

/** Text for one end's untagged VLAN in a native mismatch. */
export const nativeText = (value) => (value === null ? 'none (all tagged)' : `VLAN ${value}`)

/** Human list of VLAN ids, collapsing runs: [1,2,3,10] -> "1-3, 10". */
export function vlanRangeText(ids) {
  const sorted = [...new Set(ids)].sort((a, b) => a - b)
  const out = []
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    out.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]))
    i = j
  }
  return out.join(', ')
}

/**
 * A device's edge for `vlan` (backend vlan-edge.js): { ports, accessPorts,
 * clients, watched[] }, a zero entry when the device has edge data but nothing
 * on this VLAN, or null when it has none.
 */
export function vlanEdgeAt(node, vlan) {
  const v = node?.data?.vlans
  if (!v?.edgeSources || vlan === null || vlan === undefined) return null
  return v.edge?.find((e) => e.vlan === vlan) || { vlan, ports: 0, accessPorts: 0, clients: 0, watched: [] }
}

/**
 * How a device that carries `vlan` uses it: 'hosts' (access ports, clients or
 * watched devices on it), 'transit' (only passes it between links: its port
 * configuration was read and no client was seen on it), or null (can't tell).
 */
export function vlanEdgeKind(node, vlan) {
  const edge = vlanEdgeAt(node, vlan)
  if (!edge) return null
  if (edge.ports || edge.clients || edge.watched.length) return 'hosts'
  return node.data.vlans.edgeSources.ports ? 'transit' : null
}

/** "3 ports · 12 clients · 1 watched", parts with a zero left out. */
export function edgeCountText(edge) {
  if (!edge) return ''
  const parts = []
  if (edge.ports) parts.push(`${plural(edge.ports, 'port')}${edge.trunkPorts ? ` (${edge.trunkPorts} trunk${edge.trunkPorts === 1 ? '' : 's'})` : ''}`)
  if (edge.clients) parts.push(plural(edge.clients, 'client'))
  const watched = Array.isArray(edge.watched) ? edge.watched.length : edge.watched || 0
  if (watched) parts.push(`${watched} watched`)
  return parts.join(' · ')
}

const MANAGEMENT_BY = { 'mac-table': 'MAC learned there', subnet: 'IP in its subnet', native: 'untagged on the port' }

/**
 * For a device whose VLANs were inferred from its switch port (backend
 * vlan-inference.js): "From Sw-CoreA 1/1/20", or '' when they weren't.
 */
export function inferredFromText(vlans) {
  const from = vlans?.inferred?.from
  if (!from?.length) return ''
  return `From ${from.map((f) => `${f.name} ${f.port}`).join(', ')}`
}

/** "Management VLAN 9 (MAC learned there, IP in its subnet)", or ''. */
export function managementText(vlans) {
  const m = vlans?.inferred?.management
  if (!m) return ''
  return `Management VLAN ${m.vlan} (${m.by.map((b) => MANAGEMENT_BY[b] || b).join(', ')})`
}

/** Is `vlan` the device's (inferred) management VLAN? */
export const isManagementVlan = (node, vlan) => vlan !== null && node?.data?.vlans?.inferred?.management?.vlan === vlan

/** The legend's edge line for a VLAN (graph.vlans entry with `edge`). */
export function vlanEdgeSummaryText(entry) {
  const e = entry?.edge
  if (!e) return ''
  if (!e.devices && !e.inferred) return 'No access port or client seen on it'
  const out = []
  if (e.devices) {
    const parts = [plural(e.ports, 'edge port')]
    if (e.clients) parts.push(plural(e.clients, 'client'))
    if (e.watched) parts.push(`${e.watched} watched`)
    out.push(`Reaches hosts on ${plural(e.devices, 'device')}: ${parts.join(', ')}`)
  }
  if (e.inferred) {
    const taken = `${e.inferred === 1 ? '1 AP or host' : `${e.inferred} APs or hosts`} on a switch port that passes it`
    out.push(e.managed ? `${taken}, ${e.managed} managed on it` : taken)
  }
  return out.join('; ')
}
