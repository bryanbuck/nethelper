/**
 * Watched devices: things on the network that are not network gear (printers,
 * cameras, IoT devices, servers...) and that NetHelper only keeps an eye on
 * with ping. A watched device is a Device with type WATCHED_TYPE and a
 * category. The value lists mirror backend/src/constants/watched-devices.js
 * (parity-tested).
 */
export const WATCHED_TYPE = 'endpoint'

export const WATCHED_CATEGORIES = ['printer', 'camera', 'phone', 'iot', 'server', 'firewall', 'ups', 'other']

// Values of the Devices list `class` filter (and the page's ?class=)
export const DEVICE_CLASSES = ['network', 'watched']

export const WATCHED_OFFLINE_RULE = 'device.watched-offline'

// A watched device's own alert delay (Device.alertDelaySeconds), counted from
// when it reads offline (3 missed 60 s sweeps, about 3 min). null = the rule's
// settle time. The pickers use RULE_DELAY for null: a select can't hold null.
export const ALERT_DELAYS = [0, 900, 3600]
export const RULE_DELAY = 'rule'
export const ALERT_DELAY_OPTIONS = [
  { value: RULE_DELAY, title: 'Rule default', short: '', subtitle: '5 more minutes unless changed under Settings → Alerts' },
  { value: 0, title: 'As soon as it is offline', short: 'at once', subtitle: 'About 3 min after it stops answering' },
  { value: 900, title: 'After 15 minutes offline', short: '15 min', subtitle: 'About 18 min after it stops answering' },
  { value: 3600, title: 'After an hour offline', short: '1 h', subtitle: 'About 63 min after it stops answering' }
]
/** Picker value ↔ Device.alertDelaySeconds. */
export const delayToPicker = (seconds) => (ALERT_DELAYS.includes(seconds) ? seconds : RULE_DELAY)
export const pickerToDelay = (value) => (value === RULE_DELAY ? null : value)
export const alertDelayInfo = (seconds) => ALERT_DELAY_OPTIONS.find((o) => o.value === delayToPicker(seconds))

export const WATCHED_CATEGORY_INFO = {
  printer: { label: 'Printer', icon: 'mdi-printer' },
  camera: { label: 'Camera', icon: 'mdi-cctv' },
  phone: { label: 'Phone', icon: 'mdi-phone-classic' },
  iot: { label: 'IoT device', icon: 'mdi-chip' },
  server: { label: 'Server', icon: 'mdi-server' },
  firewall: { label: 'Firewall', icon: 'mdi-wall-fire' },
  ups: { label: 'UPS / power', icon: 'mdi-battery-charging' },
  other: { label: 'Other', icon: 'mdi-devices' }
}

export const categoryInfo = (category) => WATCHED_CATEGORY_INFO[category] || WATCHED_CATEGORY_INFO.other

export const categoryOptions = () =>
  WATCHED_CATEGORIES.map((value) => ({ value, title: WATCHED_CATEGORY_INFO[value].label, icon: WATCHED_CATEGORY_INFO[value].icon }))

/** Is this device a watched device (ping only), not network gear? */
export const isWatched = (device) => device?.type === WATCHED_TYPE

/**
 * A best guess at the category from what a scan or a switch saw (a MAC
 * vendor name, a hostname, a cloud's client profile). Only a starting value
 * for the Watch dialog; 'other' when nothing says.
 */
export function guessCategory({ vendor = '', hostname = '', profile = null } = {}) {
  const text = [vendor, hostname, profile?.category, profile?.function, profile?.os].filter(Boolean).join(' ').toLowerCase()
  if (/print|laserjet|officejet|lexmark|brother|epson|kyocera|ricoh|xerox|zebra/.test(text)) return 'printer'
  if (/camera|cctv|axis|hikvision|dahua|amcrest|reolink/.test(text)) return 'camera'
  if (/phone|voip|polycom|yealink|\bsep[0-9a-f]{6}/.test(text)) return 'phone'
  if (/\bups\b|\bapc\b|eaton|tripp/.test(text)) return 'ups'
  if (/firewall|fortinet|fortigate|palo alto|sonicwall|pfsense|opnsense/.test(text)) return 'firewall'
  if (/server|esxi|vmware|proxmox|synology|qnap|supermicro|idrac|\bilo\b/.test(text)) return 'server'
  if (/iot|sensor|thermostat|espressif|raspberry|shelly|sonos|tuya|nest/.test(text)) return 'iot'
  return 'other'
}

/**
 * Availability as the table and the device page show it:
 * { text, color, detail } from { uptimePct, outages, downMs, knownMs }.
 * No data reads "No data", never 100%.
 */
export function uptimeInfo(a) {
  if (!a || a.uptimePct === null || a.uptimePct === undefined) {
    return { text: 'No data', color: 'medium-emphasis', detail: 'No ping history in this period yet' }
  }
  const pct = a.uptimePct
  // 99.95 would round to "100%": say so only when it never went down
  const text = pct === 100 && a.outages > 0 ? '99.9%' : `${pct}%`
  const color = pct >= 99 ? 'success' : pct >= 95 ? 'warning' : 'error'
  const detail = a.outages === 0 ? 'No outages' : `${a.outages} outage${a.outages === 1 ? '' : 's'}`
  return { text, color, detail }
}

/** "sw-1 · 1/1/5" for a connectedTo, with what state the sighting is in. */
export function connectedText(c) {
  if (!c) return ''
  return `${c.deviceName} · ${c.portLabel || c.port}`
}

const samePort = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase()

/**
 * The Overview's "Moved here from ..." line: the newest port move
 * (`lastMove` from GET /devices/:id), shown only while the device is still
 * on the port it moved to. "Sw-CoreA 1/1/23" for another switch, "port
 * 1/1/23" on the same one. null when there is nothing to say.
 */
export function moveInfo(lastMove, connected) {
  if (!lastMove?.from || !lastMove.to || !connected || connected.state === 'gone') return null
  if (lastMove.to.switchId !== connected.deviceId || !samePort(lastMove.to.port, connected.port)) return null
  const { from } = lastMove
  const fromText = from.switchId === lastMove.to.switchId ? `port ${from.port}` : `${from.switchName} ${from.port}`
  return { from: fromText, vlan: from.vlan ?? null, at: lastMove.at }
}

/**
 * The Overview's note when the switch port a watched device is on gave no
 * address (or only the device's own, e.g. from a router's stale ARP entry)
 * and its known one doesn't answer: after a move to another subnet,
 * NetHelper keeps pinging the old IP until a switch it reads (the VLAN's
 * router, or DHCP snooping) or the cloud reports the new one. null otherwise.
 */
export function addressUnknownInfo(device, connected) {
  if (!connected || connected.state === 'gone') return null
  if (connected.ip && connected.ip !== device?.ipAddress) return null
  if (!device || device.pingStatus === 'online') return null
  const where = `${connected.deviceName} ${connected.portLabel || connected.port}`
  return {
    title: `Its address on ${where} isn't known`,
    text: 'None of the switches NetHelper reads has a current entry for this MAC in its ARP or DHCP snooping tables, and the cloud ' +
      `doesn't report one, so NetHelper keeps pinging ${device.ipAddress || 'its last address'}. ` +
      'If the switch that routes this VLAN is cloud-managed, turn on "Also read its own tables over SSH" on its Ports tab; ' +
      'or turn on DHCP snooping for the VLAN on the access switch.'
  }
}

// LLDP/CDP capability names as people say them (backend topology/neighbor.js caps()).
const CAPABILITY_LABELS = { telephone: 'phone', station: 'end station', 'wlan-ap': 'access point', bridge: 'bridge', router: 'router' }

/**
 * What the device says about itself over LLDP or CDP on its switch port
 * (a sighting's `lldp`: { sysName, capabilities, portDesc }), or null when it
 * said nothing useful. { name, detail }: "SEP001F9EABFA00.Buck.local",
 * "phone, bridge · its port SW PORT".
 */
export function announcedAs(lldp) {
  if (!lldp) return null
  const caps = (lldp.capabilities || []).map((c) => CAPABILITY_LABELS[c] || c)
  const detail = [caps.join(', '), lldp.portDesc && `its port ${lldp.portDesc}`].filter(Boolean).join(' · ')
  if (!lldp.sysName && !detail) return null
  return { name: lldp.sysName || 'No name given', detail }
}
