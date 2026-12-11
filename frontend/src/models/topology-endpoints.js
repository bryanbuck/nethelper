/**
 * Endpoint-to-endpoint path trace: from one host to another (a Port Identity
 * client or watched device, found by the fleet search) or to a map device,
 * assembled from what NetHelper collected. Never simulated traffic.
 *
 *   same VLAN       host A → its switch port → the L2 path in the VLAN → host B
 *   other VLANs     the L2 path in A's VLAN to a device that routes it (taken
 *                   as A's gateway: the gateway itself isn't read), the
 *                   routing step, the L2 path in B's VLAN from there
 *   no device routes both: the two routers, and a gap between them that says
 *                   routing tables aren't read
 *
 * Every L2 segment is models/topology-path.js tracePath() with that VLAN, so
 * it takes only links carrying it and goes around links spanning tree blocks.
 * A host's VLAN is the one its switch learned its MAC on, else the VLAN whose
 * routed subnet holds its IP.
 */
import { tracePath } from './topology-path'

export const ENDPOINT_NOTE = 'From each host\'s switch port over discovered links in its VLAN, leaving out links spanning tree blocks. Between VLANs it goes through a device that routes both, taken as the gateway (the hosts\' own gateway setting isn\'t read). Routing tables and ECMP aren\'t read.'

const nameOf = (nodesById, id) => nodesById.get(id)?.data?.name || id

/** A search result (GET /devices/ports/search client) as a ride endpoint. */
export function hostEndpoint(client) {
  const name = client.watched?.name || client.hostname || client.ip || client.mac
  return {
    kind: 'host',
    key: `host:${client.mac}@${client.device?.id}`,
    name,
    mac: client.mac,
    ip: client.ip || null,
    vlan: Number.isInteger(client.vlan) ? client.vlan : null,
    switchId: client.device?.id ? `device:${client.device.id}` : null,
    switchName: client.device?.name || null,
    port: client.portLabel || client.port,
    watched: Boolean(client.watched)
  }
}

/** "printer-3 (10.0.10.5)", the address left out when it is the name. */
const hostLabel = (host) => `${host.name}${host.ip && host.ip !== host.name ? ` (${host.ip})` : ''}`

/** "printer-3 (10.0.10.5) · Sw-A 1/1/7" for the ride's pickers. */
export function hostTitle(host) {
  return `${hostLabel(host)} · ${host.switchName || '?'} ${host.port}`
}

function ipToInt(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || '').trim())
  return m ? m.slice(1).reduce((n, o) => (n * 256) + Number(o), 0) : null
}

/** The VLAN whose routed subnet (an SVI on a map device) holds `ip`, or null. */
export function vlanForIp(graph, ip) {
  const addr = ipToInt(ip)
  if (addr === null) return null
  for (const node of graph?.nodes || []) {
    for (const r of node.data?.vlans?.routed || []) {
      const m = /^([\d.]+)\/(\d+)$/.exec(String(r.ip || ''))
      const net = m ? ipToInt(m[1]) : null
      const bits = m ? Number(m[2]) : NaN
      if (net === null || !(bits >= 1 && bits <= 32)) continue
      const size = 2 ** (32 - bits)
      if (Math.floor(addr / size) === Math.floor(net / size)) return r.vlan
    }
  }
  return null
}

const routerIp = (nodesById, id, vlan) => {
  const ip = nodesById.get(id)?.data?.vlans?.routed?.find((r) => r.vlan === vlan)?.ip
  return ip ? String(ip).replace(/\/\d+$/, '') : null
}

/** An L2 segment in one VLAN; a segment that starts where it ends has no hops. */
function segment(graph, from, to, vlan, { vni, layers }) {
  if (from === to) return { hops: [], stops: [from], stp: null }
  return tracePath(graph, from, to, { vlan, vni, onLayer: vlan !== null && layers.includes(vlan) })
}

function mergeStp(parts) {
  const list = parts.map((p) => p?.stp).filter(Boolean)
  if (!list.length) return null
  const reads = list.map((s) => s.readAt).filter(Boolean).sort()
  const unplaced = new Map()
  for (const s of list) for (const u of s.unplaced) unplaced.set(u.name, u)
  return {
    avoided: [...new Set(list.flatMap((s) => s.avoided))],
    unread: [...new Set(list.flatMap((s) => s.unread))],
    unplaced: [...unplaced.values()],
    readAt: reads[0] || null
  }
}

const hopCount = (seg) => seg.hops.filter((h) => h.kind === 'link' || h.kind === 'tunnel').length

/** The routing device of `vlan` closest to `at` over that VLAN's links, with its segment. */
function nearestRouter(graph, routers, at, vlan, opts, reverse = false) {
  let best = null
  for (const r of routers) {
    const seg = reverse ? segment(graph, r, at, vlan, opts) : segment(graph, at, r, vlan, opts)
    if (seg.reason) continue
    if (!best || hopCount(seg) < hopCount(best.seg)) best = { router: r, seg }
  }
  return best
}

/**
 * @param {Object} graph   the Network Map graph
 * @param {Object} from    { kind: 'node', id } | hostEndpoint()
 * @param {Object} to      same
 * @param {{ vlan?: number|null, vni?: number|null, layers?: number[] }} [opts]
 *   vlan: the ride's "Within" VLAN, for a device-to-device trace only
 * @returns tracePath()'s shape: { hops, stops, note, stp } or { hops: [], stops: [], reason }
 */
export function traceEndpoints(graph, from, to, { vlan = null, vni = null, layers = [] } = {}) {
  const fail = (reason) => ({ hops: [], stops: [], reason })
  if (!from || !to) return fail('Pick where the path starts and ends.')
  if (from.kind !== 'host' && to.kind !== 'host') {
    return tracePath(graph, from.id, to.id, { vlan, vni, onLayer: vlan !== null })
  }
  const nodesById = new Map((graph?.nodes || []).map((n) => [n.id, n]))
  const opts = { vni, layers }

  const resolve = (end) => {
    if (end.kind !== 'host') return { at: end.id, vlan: null, host: null }
    if (!end.switchId || !nodesById.has(end.switchId)) return { error: `${end.name}'s switch${end.switchName ? `, ${end.switchName},` : ''} isn't on this map.` }
    return { at: end.switchId, vlan: end.vlan ?? vlanForIp(graph, end.ip), host: end }
  }
  const a = resolve(from)
  const b = resolve(to)
  if (a.error || b.error) return fail(a.error || b.error)
  if (a.host && b.host && a.host.key === b.host.key) return fail('Pick two different hosts.')
  for (const end of [a, b]) {
    if (end.host && end.vlan === null) return fail(`${end.host.name}'s VLAN isn't known: its switch didn't say, and its address isn't in a subnet routed on this map.`)
  }
  // Host to a map device: the host's VLAN all the way.
  const va = a.vlan ?? b.vlan
  const vb = b.vlan ?? a.vlan

  const attachIn = a.host ? [{ kind: 'attach', from: a.at, to: a.at, text: `${hostLabel(a.host)} on ${nameOf(nodesById, a.at)} ${a.host.port}, VLAN ${va}` }] : []
  const attachOut = b.host ? [{ kind: 'attach', from: b.at, to: b.at, text: `${nameOf(nodesById, b.at)} ${b.host.port} → ${hostLabel(b.host)}` }] : []
  const done = (middle, parts, extra = {}) => {
    const hops = [...attachIn, ...middle, ...attachOut]
    return { hops, stops: [hops[0]?.from ?? a.at, ...hops.map((h) => h.to)], note: ENDPOINT_NOTE, stp: mergeStp(parts), ...extra }
  }
  const segFail = (seg, what) => fail(`${what}: ${seg.reason}`)

  if (va === vb) {
    const seg = segment(graph, a.at, b.at, va, opts)
    return seg.reason ? segFail(seg, `In VLAN ${va}`) : done(seg.hops, [seg])
  }

  const routersOf = (v) => (graph.vlans || []).find((e) => e.id === v)?.routedOn || []
  const ra = routersOf(va)
  const rb = routersOf(vb)
  if (!ra.length) return fail(`VLAN ${va} isn't routed on any device on this map, so where its traffic leaves the VLAN isn't known.`)
  if (!rb.length) return fail(`VLAN ${vb} isn't routed on any device on this map, so where traffic enters it isn't known.`)

  // A device that routes both VLANs: the fewest hops through it.
  let best = null
  for (const r of ra.filter((id) => rb.includes(id))) {
    const s1 = segment(graph, a.at, r, va, opts)
    const s2 = segment(graph, r, b.at, vb, opts)
    if (s1.reason || s2.reason) continue
    const n = hopCount(s1) + hopCount(s2)
    if (!best || n < best.n) best = { r, s1, s2, n }
  }
  if (best) {
    const { r, s1, s2 } = best
    // On the VLAN tiers, step straight from one tier to the other at the router.
    let h1 = s1.hops
    let h2 = s2.hops
    const tierToTier = h1.at(-1)?.kind === 'down' && h2[0]?.kind === 'up'
    if (tierToTier) {
      h1 = h1.slice(0, -1)
      h2 = h2.slice(1)
    }
    const from1 = tierToTier ? s1.hops.at(-1).from : r
    const to2 = tierToTier ? s2.hops[0].to : r
    const ipA = routerIp(nodesById, r, va)
    const ipB = routerIp(nodesById, r, vb)
    const route = {
      kind: 'route',
      from: from1,
      to: to2,
      text: `${nameOf(nodesById, r)} routes VLAN ${va}${ipA ? ` (${ipA})` : ''} to VLAN ${vb}${ipB ? ` (${ipB})` : ''}`
    }
    const others = [...new Set([...ra, ...rb])].filter((id) => id !== r && ra.includes(id) && rb.includes(id))
    return done([...h1, route, ...h2], [s1, s2], others.length ? { alsoRoutedOn: others.map((id) => nameOf(nodesById, id)) } : {})
  }

  // Different routers: each side to its nearest, with the unread part between.
  const nearA = nearestRouter(graph, ra, a.at, va, opts)
  const nearB = nearestRouter(graph, rb, b.at, vb, opts, true)
  if (!nearA) return segFail(segment(graph, a.at, ra[0], va, opts), `No path in VLAN ${va} to ${nameOf(nodesById, ra[0])}, which routes it`)
  if (!nearB) return segFail(segment(graph, rb[0], b.at, vb, opts), `No path in VLAN ${vb} from ${nameOf(nodesById, rb[0])}, which routes it`)
  const gap = {
    kind: 'gap',
    // Floor to floor: a segment on a VLAN tier steps off it at the router.
    from: nearA.router,
    to: nearB.router,
    text: `${nameOf(nodesById, nearA.router)} routes VLAN ${va}; how traffic gets from there to ${nameOf(nodesById, nearB.router)}, which routes VLAN ${vb}, isn't known (routing tables aren't read)`
  }
  return done([...nearA.seg.hops, gap, ...nearB.seg.hops], [nearA.seg, nearB.seg], { gap: true })
}
