/**
 * Discovery: where a scanned host's MAC came from (`macSource`) and why a host
 * has none (`macMissing`). Value lists mirror backend
 * src/constants/discovery.js (parity-tested in tests/unit/discovery-mac.spec.js).
 * Scans from before 0.9.3-beta.2 carry neither: those rows show the MAC alone.
 */

export const MAC_SOURCES = Object.freeze(['nmap', 'neighbor-table', 'this-server', 'port-identity', 'cloud'])

export const MAC_MISSING_REASONS = Object.freeze([
  'bridge-network', 'routed', 'collection-off', 'several-macs', 'no-arp-entry'
])

const SOURCE_INFO = {
  nmap: {
    label: 'Sweep',
    icon: 'mdi-radar',
    tooltip: "From the sweep itself: nmap read it on one of the NetHelper server's own segments."
  },
  'neighbor-table': {
    label: 'ARP table',
    icon: 'mdi-table',
    tooltip: "From the NetHelper server's ARP table after the sweep: the host is on one of the server's own segments."
  },
  'this-server': {
    label: 'This server',
    icon: 'mdi-server',
    tooltip: 'This is the NetHelper server itself: the MAC of its own network interface.'
  },
  'port-identity': {
    label: 'Port Identity',
    icon: 'mdi-ethernet',
    tooltip: 'The one MAC a switch sees on this address right now, from Port Identity (switch MAC and ARP tables, DHCP snooping).'
  },
  cloud: {
    label: 'Cloud',
    icon: 'mdi-cloud-outline',
    tooltip: 'From the cloud inventory device matched on this address.'
  }
}

const MISSING_INFO = {
  'bridge-network':
    "NetHelper runs in Docker's bridge network, so it can't read the server's ARP table. " +
    "Host networking gives MACs on the server's own segments; Port Identity gives them on routed ones.",
  routed:
    'On a routed subnet, where only the router knows the MAC, and no switch NetHelper reads sees one on this address. ' +
    'Port Identity fills it in once NetHelper reads the device that routes this VLAN.',
  'collection-off':
    'On a routed subnet, where only the router knows the MAC. Port Identity, which could fill it in from the switches, ' +
    'is turned off (Settings → Data collection).',
  'several-macs':
    'Switches see more than one MAC on this address right now (a stale ARP entry beside a new lease, for example), so none was taken.',
  'no-arp-entry':
    "On one of the NetHelper server's own segments, but the server's ARP table had no entry for it after the sweep. Another scan usually finds it."
}

/**
 * The MAC cell's source note. null for a row without a MAC or from an older
 * scan. A cloud source names the integration when the row has one.
 * @returns {{ label, icon, tooltip }|null}
 */
export function macSourceInfo (item) {
  if (!item?.macAddress) return null
  const info = SOURCE_INFO[item.macSource]
  if (!info) return null
  const integration = item.macSource === 'cloud' && item.centralMatch?.integrationName
  return integration ? { ...info, tooltip: `From ${integration}: the device matched on this address.` } : info
}

/**
 * Why the row has no MAC, in words. null when it has one, or for an older
 * scan that didn't record a reason.
 */
export function macMissingInfo (item) {
  if (!item || item.macAddress) return null
  return MISSING_INFO[item.macMissing] || null
}
