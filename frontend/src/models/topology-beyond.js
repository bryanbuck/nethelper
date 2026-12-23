/**
 * What lies beyond the gateways on the Network Map: the Internet and other
 * clouds, the gateways that are nowhere on the map (kind `hop`: a default
 * route's next hop), and the lines to them (`graph.beyond`, built by the backend's
 * topology/beyond.js). Kept apart from the graph's own nodes and links, so
 * Trace path, counts and overlays never go through a cloud.
 */
export const CloudKindInfo = {
  internet: { label: 'Internet', icon: 'mdi-cloud-outline' },
  mpls: { label: 'MPLS', icon: 'mdi-cloud-lock-outline' },
  vpn: { label: 'VPN', icon: 'mdi-shield-lock-outline' },
  other: { label: 'Other network', icon: 'mdi-cloud-outline' },
  unknown: { label: 'Unknown network', icon: 'mdi-cloud-question-outline' }
}

/** What a user can draw (the backend's CLOUD_KINDS). */
export const DRAWN_KINDS = ['internet', 'mpls', 'vpn', 'other']

export const cloudIcon = (kind) => (CloudKindInfo[kind] || CloudKindInfo.other).icon

/** What the line is called on the map; '' when it has nothing to say. */
export function beyondLabel(line) {
  if (line.how === 'hop') return line.port || line.interface || ''
  // The box it ends at already shows the address.
  if (line.target?.startsWith('hop:')) return ''
  if (line.how === 'route') return line.nextHop ? `via ${line.nextHop}` : ''
  if (line.how === 'manual') return line.name || ''
  const lte = line.kind === 'lte' && !/lte/i.test(line.name)
  return [line.name, lte && 'LTE', line.up === false && 'down'].filter(Boolean).join(' · ')
}

/**
 * How far each line moves aside (2D map, pixels) so the uplinks between one
 * cloud and one device run next to each other, their names stepped apart.
 * @returns {Map<string, { shift: number, labelShift: number }>} by line id
 */
export function beyondShifts(lines) {
  const groups = new Map()
  for (const line of lines || []) {
    const key = `${line.source}|${line.target}`
    groups.set(key, [...(groups.get(key) || []), line.id])
  }
  const shifts = new Map()
  for (const ids of groups.values()) {
    const gap = ids.length > 1 ? Math.min(50, 140 / (ids.length - 1)) : 0
    ids.forEach((id, i) => {
      const at = i - (ids.length - 1) / 2
      shifts.set(id, { shift: at * gap, labelShift: at * 28 })
    })
  }
  return shifts
}

/** How the line is known, in a sentence. */
export function beyondText(line, wan) {
  if (line.how === 'manual') return 'Drawn by hand.'
  if (line.how === 'hop') {
    return `Its default route goes to ${line.nextHop}${line.interface ? ` on ${line.interface}` : ''}${line.port ? `, seen on port ${line.port}` : ''}.`
  }
  if (line.how === 'uplink') {
    const state = line.up === null ? 'state not reported' : line.up ? 'up' : 'down'
    return `WAN uplink${line.kind === 'lte' ? ' (LTE)' : ''}, ${state}${wan?.source ? `, reported by ${wan.source}` : ''}.`
  }
  const count = line.usedBy?.length || 0
  if (!line.nextHop) return `Worked out: ${count} device${count === 1 ? ' uses' : 's use'} it as default gateway, and NetHelper can't read its own way out.`
  return `Worked out: the default route${count > 1 ? ` of ${count} devices` : ''} goes to ${line.nextHop}, which is not in the inventory.`
}

/** A default route in the device panel: "10.0.0.1 (vlan10) via Sw-Core". */
export function defaultRouteText(route) {
  const hop = [route.nextHop, route.interface && `(${route.interface})`].filter(Boolean).join(' ')
  const vrf = route.vrf && route.vrf !== 'default' ? `VRF ${route.vrf}: ` : ''
  if (!route.via?.length) return `${vrf}${hop}, not in inventory`
  if (route.via.length === 1) return `${vrf}via ${route.via[0].name}, ${hop}`
  return `${vrf}${hop}, held by ${route.via.map((v) => v.name).join(' and ')}`
}
