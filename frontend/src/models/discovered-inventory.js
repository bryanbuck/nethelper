/**
 * How a discovered host relates to the inventory (`inventory` on each scan
 * row, from backend discovery.service.js inventoryMatch()): the device you
 * already have, or a real disagreement worth a look.
 */

/**
 * Display for the Discovery table's In inventory column and the import
 * dialog. null when the host matched nothing.
 * @returns {{ label, color, icon, tooltip, known: boolean }|null}
 */
export function inventoryInfo(item) {
  const inv = item?.inventory
  if (!inv) return null
  const icon = inv.watched ? 'mdi-eye-outline' : 'mdi-lan'
  if (inv.match === 'moved') {
    return {
      label: `${inv.name}, at ${inv.ipAddress}`,
      color: 'warning',
      icon: 'mdi-swap-horizontal',
      tooltip: `Same MAC as ${inv.name}, which NetHelper has at ${inv.ipAddress}. The device may have moved to this address.`,
      known: false
    }
  }
  if (inv.match === 'address-taken') {
    return {
      label: `Address of ${inv.name}`,
      color: 'warning',
      icon: 'mdi-alert-outline',
      tooltip: `${inv.name} has this address in NetHelper, with another MAC (${inv.macAddress}). Another device may now hold its address.`,
      known: false
    }
  }
  return {
    label: inv.name,
    color: undefined,
    icon,
    tooltip: `Already in your inventory${inv.watched ? ' as a watched device' : ''}.`,
    known: true
  }
}
