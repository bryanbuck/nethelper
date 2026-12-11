/**
 * Spanning tree on the Network Map's links, as the backend put it there
 * (`edge.stp`, backend topology/link-stp.js, from Port Identity's last read).
 * Shared by the Trace path walk (models/topology-path.js), the 2D canvas and
 * the 3D scene plan (utils/topology3d.js), so all three agree on what a
 * blocked link is.
 *
 * A block's `vlans` is 'all' (CIST/MST0/IST, or no instance), a list (RPVST
 * or PVST), or null (another MST instance, whose VLANs aren't read).
 */

/**
 * Whether STP blocks the link for the given VLAN. Without a VLAN only blocks
 * covering every VLAN count, and unknown ones (null), which may.
 */
export function edgeStpBlocked(edge, vlan = null) {
  return (edge?.stp?.blocked || []).some((b) => b.vlans === 'all' || b.vlans === null ||
    (vlan !== null && Array.isArray(b.vlans) && b.vlans.includes(vlan)))
}

/**
 * How to draw a link: 'blocked' (edgeStpBlocked for this view), 'partial'
 * (no VLAN chosen and STP blocks it for some VLANs only), or null.
 */
export function edgeStpState(edge, vlan = null) {
  if (!edge?.stp?.blocked?.length) return null
  if (edgeStpBlocked(edge, vlan)) return 'blocked'
  return vlan === null ? 'partial' : null
}

/** The nodes at whose end STP blocks the link (usually one). */
export function stpBlockedEnds(edge) {
  return [...new Set((edge?.stp?.blocked || []).map((b) => b.node))]
}

/** Short label text for a link STP blocks, for the map's link labels. */
export function stpEdgeLabel(state, edge) {
  if (state === 'blocked') return 'STP blocked'
  if (state !== 'partial') return ''
  const vlans = [...new Set((edge.stp.blocked || []).flatMap((b) => (Array.isArray(b.vlans) ? b.vlans : [])))].sort((a, b) => a - b)
  return vlans.length ? `STP blocks VLAN ${vlans.join(', ')}` : 'STP blocks some VLANs'
}

/** "Sw-CoreA 1/1/49 (in lag1): Alternate, VLAN 10" for one blocked end. */
export function stpBlockText(block, nodesById) {
  const where = `${nodesById.get(block.node)?.data?.name || block.node} ${block.port}${block.via ? ` (in ${block.via})` : ''}`
  const why = block.inconsistent?.length ? block.inconsistent.join(', ') : block.role || 'blocking'
  const vlans = block.vlans === 'all' ? ''
    : Array.isArray(block.vlans) ? `, VLAN ${block.vlans.join(', ')}`
      : `, ${(block.instances || []).join(', ') || 'an instance'} (its VLANs aren't read)`
  return `${where}: ${why}${vlans}`
}
