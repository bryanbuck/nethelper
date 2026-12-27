/**
 * Display model for the detail panel of an Activity item or alert
 * (components/activity/EventDetailDrawer.vue): the reply of GET /activity/:id
 * (backend services/event-detail.service.js) as the lines and buttons shown.
 * What an event means and what to check comes from the backend's guides
 * (constants/event-guides.js); this file only says how to show it.
 */

import { activityInfo, durationLabel, timeAgo } from '@/models/activity'
import { eventInfo } from '@/models/device-events'
import { checkStatusInfo } from '@/models/checks'
import { DeviceStatusInfo, displayStatus, effectiveStatus, isNetworkGear } from '@/models/Device'
import { cloudProviderLabel, liveStateMode } from '@/models/vendors'
import { driftLink } from '@/models/alerts'

const ms = (value) => new Date(value).getTime()
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The panel's address: /activity?item=… or /alerts?item=… */
export const alertItemId = (alertId) => `alert:${alertId}`

/** The displayed status of the item's device: { text, color, icon }, or null without one. */
export function deviceStatus(device) {
  if (!device) return null
  const shown = displayStatus(device)
  const { label, color, icon } = DeviceStatusInfo[shown] || DeviceStatusInfo.unknown
  return { text: shown === 'acknowledged' ? 'Now offline, acknowledged' : `Now ${label.toLowerCase()}`, color, icon }
}

/** What was reported, in its own words. A cleared alarm says what it was, then how it ended. */
export function messageLines({ item }) {
  const { detail } = activityInfo(item)
  if (item.kind !== 'cloud-alarm') return detail ? [detail] : []
  return [item.summary, item.type === 'cloud-alarm.cleared' && detail].filter(Boolean)
}

// --- Is it still so? ---------------------------------------------------------

// What "still so" is called: a recovery or a link coming up is no problem.
const GOOD = /\.(online|up|connected)$/

/**
 * One line on whether it is still so, and for how long:
 * { text, color, icon, chip }.
 */
export function currentLine(detail, now = Date.now()) {
  const { current, item } = detail
  if (!current) return null
  const lasted = (from, to) => durationLabel(ms(to) - ms(from))
  const good = item.kind !== 'alert' && item.kind !== 'cloud-alarm' && GOOD.test(item.type)

  if (current.state === 'moment') {
    if (item.kind === 'cloud-alarm') {
      return { chip: 'One-time event', color: 'medium-emphasis', icon: 'mdi-circle-small', text: 'The cloud reported this once and does not say when it ends.' }
    }
    return null
  }
  if (good) {
    const outage = current.before && !GOOD.test(current.before.type) ? ` It took ${lasted(current.before.at, current.since)}.` : ''
    return current.state === 'ongoing'
      ? { chip: 'Still so', color: 'success', icon: 'mdi-check-circle-outline', text: `No change since, for ${lasted(current.since, now)}.${outage}` }
      : { chip: 'Changed since', color: 'warning', icon: 'mdi-swap-vertical', text: `It changed again after ${lasted(current.since, current.until)}.${outage}` }
  }
  // A port without a link is often just a device that is off: said, not flagged.
  if (item.type === 'port.link.down' && current.state === 'ongoing') {
    return { chip: 'Still down', color: undefined, icon: 'mdi-arrow-down', text: `For ${lasted(current.since, now)}, since ${new Date(current.since).toLocaleString()}.` }
  }
  if (current.state === 'ongoing') {
    const acked = detail.alert?.status === 'acknowledged'
    const who = detail.alert?.acknowledgedBy?.name || (detail.alert?.acknowledgedByAutomation && `automation ${detail.alert.acknowledgedByAutomation.name}`)
    return {
      chip: acked ? 'Acknowledged' : 'Ongoing',
      color: acked ? 'medium-emphasis' : 'error',
      icon: acked ? 'mdi-check' : 'mdi-alert-circle-outline',
      text: `For ${lasted(current.since, now)}, since ${new Date(current.since).toLocaleString()}.${acked && who ? ` Acknowledged by ${who}.` : ''}`
    }
  }
  const byHand = detail.alert?.resolvedBy === 'user' ? ' It was resolved by hand.' : ''
  return {
    chip: 'Over',
    color: 'success',
    icon: 'mdi-check-circle-outline',
    text: `It lasted ${lasted(current.since, current.until)} and ended ${timeAgo(current.until, now)}.${byHand}`
  }
}

// --- How often ----------------------------------------------------------------

const REPEAT_WORDS = {
  'ping.offline': 'Stopped answering ping',
  'cloud.offline': 'Offline in its cloud',
  'port.link.down': 'Lost its link',
  'port.poe.fault': 'PoE fault',
  'monitor.disconnected': 'Live monitoring lost contact',
  'device.restarted': 'Restarted',
  'config.changed': 'Config changed',
  'check.down': 'Went down',
  alert: 'This alert opened',
  'cloud-alarm': 'This alarm was raised'
}

/** "Stopped answering ping 6 times in 30 days", or that this is the only time. */
export function repeatsLine(repeats) {
  if (!repeats) return null
  const { type, count, days } = repeats
  const what = REPEAT_WORDS[type] || (type.startsWith('check.') ? 'This result' : eventInfo({ type }).label)
  if (count <= 1) return `Only time in the last ${days} days`
  return `${what} ${count} times in the last ${days} days`
}

// --- What was recorded ----------------------------------------------------------

/** The recorded facts beyond the item's one-line text: [{ label, value }]. */
export function recordedFacts(detail) {
  const { item, alert } = detail
  const data = item.data || {}
  const facts = []
  const add = (label, value) => { if (value !== null && value !== undefined && value !== '') facts.push({ label, value: String(value) }) }
  add('Port', item.port || data.ports?.join(', '))
  if (item.kind === 'cloud-alarm') {
    add('Raised by', cloudProviderLabel(item.provider))
    add('Site', item.siteName)
    add('Category', item.alarmCategory)
    add('Priority', data.priority)
    add('VLAN', data.vlans?.join(', '))
    if (item.incidents > 1) add('Incidents', item.incidents)
    add('Cleared', item.clearedReason)
  }
  if (item.kind === 'alert') {
    if (alert?.occurrences > 1) add('Seen', `${alert.occurrences} times while open`)
    add('Automation', data.automationName)
  }
  if (item.kind === 'event') {
    if (data.lastReply) add('Last ping reply', new Date(data.lastReply).toLocaleString())
  }
  return facts
}

// --- Related data ----------------------------------------------------------------

/** What Port Identity knows of a port, as short lines. `readAt` says when. */
export function portLines(facts) {
  if (!facts) return []
  const lines = []
  if (facts.linkUp !== null && facts.linkUp !== undefined) lines.push(`Link ${facts.linkUp ? 'up' : 'down'}`)
  if (facts.description) lines.push(`Description: ${facts.description}`)
  if (facts.note?.label) lines.push(`Note: ${[facts.note.label, facts.note.location].filter(Boolean).join(', ')}`)
  if (facts.vlan) {
    const { mode, untagged, allTagged } = facts.vlan
    // Some switches list the native VLAN among the allowed ones.
    const tagged = (facts.vlan.tagged || []).filter((v) => v !== untagged)
    const parts = [untagged && `untagged ${untagged}`, allTagged ? 'all others tagged' : tagged.length > 0 && `tagged ${tagged.slice(0, 8).join(', ')}${tagged.length > 8 ? '…' : ''}`]
    lines.push(`VLAN: ${parts.filter(Boolean).join(', ') || mode || 'none'}`)
  }
  if (facts.expected) lines.push(`Expected device ${facts.expected.mac}: ${facts.expected.present ? 'here' : 'not here'}`)
  return lines
}

/** "Printer-2 (10.0.0.9), gone since 2 h ago" */
export function clientLine(client, now = Date.now()) {
  const name = client.watched?.name || client.hostname || client.vendor || client.mac
  const id = [client.ip, client.mac].filter((v) => v && v !== name).join(', ')
  const when = client.state === 'gone' ? `last seen ${timeAgo(client.lastSeen, now)}` : 'on the port now'
  return { name, detail: [id, when].filter(Boolean).join(' · ') }
}

const LINK_SOURCES = { alarm: 'named by the alarm', lldp: 'seen over LLDP', cdp: 'seen over CDP', cloud: 'reported by its cloud', 'port-identity': 'its MAC was seen there' }
/** How NetHelper knows where a device is plugged in. */
export const linkSourceText = (link, now = Date.now()) => [LINK_SOURCES[link.source] || link.source, link.lastSeen && timeAgo(link.lastSeen, now)].filter(Boolean).join(', ')

const ELSEWHERE = { 'device.restarted': 'restarted', 'ping.offline': 'stopped answering ping', 'cloud.offline': 'offline in its cloud' }
export const elsewhereText = (device) => ELSEWHERE[device.type] || device.type

/** The config change this is, or the last one before the event. */
export function configLine(config, at) {
  if (!config) return null
  if (!config.change) return `No config change found in the ${config.days} days before.`
  if (config.isEvent) return config.previous ? `Compared with the backup of ${new Date(config.previous.createdAt).toLocaleString()}.` : null
  const gap = ms(at) - ms(config.change.createdAt)
  const when = gap >= 0 ? `${durationLabel(gap)} before` : `${durationLabel(-gap)} after`
  return `A backup found a changed config ${when} this.`
}

export function backupLine(backup) {
  if (!backup) return null
  const good = backup.lastSuccessAt ? `Last good backup ${timeAgo(backup.lastSuccessAt)}.` : 'No good backup yet.'
  return backup.failed ? `${good} The last try failed ${timeAgo(backup.failed.at)}.` : good
}

export function integrationLine(integration) {
  if (!integration) return null
  if (!integration.isActive) return 'This integration is turned off.'
  if (integration.syncStatus === 'failed') {
    return `The last sync failed ${timeAgo(integration.syncedAt)}${integration.syncSucceededAt ? `; the last good one was ${timeAgo(integration.syncSucceededAt)}` : ''}.`
  }
  return integration.syncedAt ? `Last synced ${timeAgo(integration.syncedAt)}.` : 'Not synced yet.'
}

export const checkLine = (check) => [checkStatusInfo(check.status).label, check.lastResult, check.lastCheckedAt && timeAgo(check.lastCheckedAt)].filter(Boolean).join(' · ')

// --- Next steps --------------------------------------------------------------------

const isAdmin = (role) => role === 'admin'
const canEdit = (role) => ['admin', 'operator'].includes(role)
const devicePath = (detail) => `/devices/${detail.device.id}`

/**
 * What a guide's action ids do (backend ACTIONS, parity-tested). `when`
 * decides whether it makes sense here and for this role; `to` is where it
 * leads. `address-lookup` and `compare` have no `to`: the panel runs them in place.
 */
export const EVENT_ACTIONS = {
  'address-lookup': {
    // Only worth asking while the device isn't plainly there.
    when: ({ device }, role) => canEdit(role) && Boolean(device?.ipAddress) && effectiveStatus(device) !== 'online'
  },
  compare: {
    label: 'Compare configs',
    icon: 'mdi-file-compare',
    when: ({ blocks }, role) => canEdit(role) && Boolean(blocks.config?.change && blocks.config.previous)
  },
  port: {
    label: 'Open the port',
    icon: 'mdi-ethernet',
    when: ({ device, blocks }) => device?.type === 'switch' && Boolean(blocks.port?.length),
    to: (detail) => ({ path: devicePath(detail), query: { tab: 'ports', port: detail.blocks.port[0].port } })
  },
  live: {
    label: 'Live port state',
    icon: 'mdi-pulse',
    when: ({ device }) => isNetworkGear(device) && Boolean(device && liveStateMode(device.platform)),
    to: (detail) => ({ path: devicePath(detail), query: { tab: 'live' } })
  },
  history: {
    label: 'Device history',
    icon: 'mdi-history',
    when: ({ device }) => Boolean(device),
    to: (detail) => ({ path: devicePath(detail), query: { tab: 'history' } })
  },
  map: {
    label: 'Show on the map',
    icon: 'mdi-sitemap-outline',
    when: ({ device }) => Boolean(device) && isNetworkGear(device),
    to: ({ device }) => ({ path: '/map', query: { device: device.id } })
  },
  checks: {
    label: 'Service checks',
    icon: 'mdi-heart-pulse',
    when: ({ blocks }) => Boolean(blocks.checks?.length),
    to: () => ({ path: '/checks' })
  },
  backups: {
    label: 'Config backups',
    icon: 'mdi-content-save-cog-outline',
    when: () => true,
    to: () => ({ path: '/devices/backups' })
  },
  drift: {
    label: 'Config drift',
    icon: 'mdi-file-compare',
    when: ({ device }) => Boolean(device),
    to: ({ device }) => driftLink(device.id)
  },
  integrations: {
    label: 'Cloud integrations',
    icon: 'mdi-cloud-cog-outline',
    when: ({ blocks }) => Boolean(blocks.integration),
    to: () => ({ path: '/settings' })
  },
  system: { label: 'System status', icon: 'mdi-monitor-dashboard', when: (_detail, role) => isAdmin(role), to: () => ({ path: '/system' }) },
  'app-backup': {
    label: 'App backup settings',
    icon: 'mdi-database-export-outline',
    when: (_detail, role) => isAdmin(role),
    to: () => ({ path: '/settings', query: { tab: 'app-backup' } })
  },
  'alert-rules': { label: 'Alert rules', icon: 'mdi-tune-variant', when: () => true, to: () => ({ path: '/settings', query: { tab: 'alerts' } }) },
  automation: {
    label: 'Open the automation',
    icon: 'mdi-robot-outline',
    when: ({ item }) => Boolean(item.data?.automationId),
    to: ({ item }) => ({ path: `/automations/builder/${item.data.automationId}` })
  }
}

/** The guide's next steps that make sense here, for this role: [{ id, label, icon, to }]. */
export function nextSteps(detail, role) {
  return (detail.guide?.actions || [])
    .filter((id) => EVENT_ACTIONS[id]?.when(detail, role))
    .map((id) => ({ id, label: EVENT_ACTIONS[id].label, icon: EVENT_ACTIONS[id].icon, to: EVENT_ACTIONS[id].to?.(detail) || null }))
}

/**
 * What "Acknowledge" would do: the open alert shown, else the alert-less
 * offline device behind a status event. null when there is nothing to
 * acknowledge, or for a viewer.
 */
export function ackTarget(detail, role) {
  if (!canEdit(role)) return null
  if (detail.alert) return detail.alert.status === 'open' ? { kind: 'alert', id: detail.alert.id } : null
  const { device } = detail
  if (detail.item.kind === 'event' && device && effectiveStatus(device) === 'offline' && !device.offlineAckedAt) {
    return { kind: 'device', id: device.id }
  }
  return null
}

/** "12 other devices", "1 other device" */
export const otherDevices = (n) => plural(n, 'other device')
