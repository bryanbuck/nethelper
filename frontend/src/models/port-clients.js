// Port Identity display metadata. The value lists mirror
// backend/src/services/ports/client-aging.js (parity-tested).
import { timeAgo } from '@/models/activity'
import { cloudProviderLabel } from '@/models/vendors'

// How much to trust a sighting now (clientFreshness on the backend).
export const FRESHNESS = {
  confirmed: { label: 'Confirmed', color: 'success', icon: 'mdi-check-circle-outline' },
  unconfirmed: { label: 'Unconfirmed', color: 'warning', icon: 'mdi-help-circle-outline' },
  stale: { label: 'Stale', color: 'warning', icon: 'mdi-clock-alert-outline' },
  gone: { label: 'Gone', color: 'grey', icon: 'mdi-minus-circle-outline' }
}

export const GONE_REASONS = {
  omitted: 'no longer seen',
  'link-down': 'port went down',
  moved: 'moved',
  'port-reassigned': 'another device took the port'
}

export const SOURCES = {
  'mac-table': 'Switch MAC table',
  lldp: 'LLDP',
  'cloud-wired': 'Cloud',
  arp: 'ARP',
  'dhcp-snooping': 'DHCP snooping'
}

/**
 * The PoE chip for a port the switch is powering (or refusing to power), from
 * the Ports view's `poe` ({ status, pdClass, powerW }); null otherwise.
 */
export function poeChip(poe) {
  if (!poe?.status) return null
  const cls = poe.pdClass != null && poe.pdClass !== '' ? `class ${poe.pdClass}` : null
  if (poe.status === 'delivering') {
    const w = typeof poe.powerW === 'number' && poe.powerW > 0 ? `${poe.powerW.toFixed(1)} W` : null
    return {
      label: w ? `PoE ${w}` : 'PoE',
      color: 'success',
      icon: 'mdi-flash',
      title: ['The switch is powering the connected device', w, cls].filter(Boolean).join(', ')
    }
  }
  if (/fault|denied|deny|error|overload|short/i.test(poe.status)) {
    return { label: 'PoE fault', color: 'error', icon: 'mdi-flash-alert', title: `The switch reports a PoE fault on this port (${poe.status})` }
  }
  return null
}

// Why spanning tree holds a port inconsistent (backend services/ports/stp.js labels; parity-tested).
export const STP_REASONS = {
  'Root Guard': 'the device on this port claims a better spanning-tree root than the network has',
  'Loop Guard': 'BPDUs stopped arriving on a port that expects them',
  'BPDU Guard': 'a BPDU arrived on a port that should have no switch behind it',
  'PVID mismatch': 'the untagged (native) VLAN differs at the two ends of the link',
  'RPVST Guard': 'an RPVST+ BPDU arrived on a port guarded against it'
}

/**
 * The spanning-tree chip for a port spanning tree blocks while it is up,
 * from the Ports view's `stp` ({ state, role, inconsistent[], instances[] }):
 * an error when it is held inconsistent (Root Guard, Loop Guard, ...), a quiet
 * note when it is a healthy backup path; null otherwise.
 */
export function stpChip(stp) {
  if (!stp) return null
  const reasons = stp.inconsistent || []
  if (reasons.length) {
    const why = reasons.map(r => STP_REASONS[r] || r).join('; ')
    return {
      label: `Blocked by STP: ${reasons.join(', ')}`,
      color: 'error',
      icon: 'mdi-lan-disconnect',
      title: `Spanning tree blocks this port: ${why}. No traffic crosses it until that stops.`
    }
  }
  if (stp.state === 'blocking') {
    return {
      label: 'STP backup path',
      color: 'info',
      icon: 'mdi-lan-pending',
      title: `Spanning tree holds this port in reserve${stp.role ? ` (role ${stp.role})` : ''}; traffic takes another link. Normal on a redundant link.`
    }
  }
  return null
}

const ALARM_COLORS = { critical: 'error', major: 'error', warning: 'warning' }

/** A chip per active cloud alarm that names the port (Ports view `cloudAlarms`). */
export function cloudAlarmChips(alarms) {
  return (alarms || []).map(a => ({
    id: a.id,
    label: a.name,
    color: ALARM_COLORS[String(a.severity || '').toLowerCase()] || 'info',
    icon: 'mdi-cloud-alert',
    title: `${cloudProviderLabel(a.provider)}: ${a.summary || a.name}${a.raisedAt ? ` (since ${timeAgo(a.raisedAt)})` : ''}`
  }))
}

// Derived kinds (derivePortKind) and the ones a user can set on a note.
export const PORT_KINDS = {
  static: { label: 'Static', color: 'primary', hint: 'The same device for a week or more' },
  dynamic: { label: 'Dynamic', color: 'info', hint: 'Several different devices this week' },
  uplink: { label: 'Uplink', color: 'secondary', hint: 'Another switch, router or gateway' },
  ap: { label: 'Access point', color: 'secondary', hint: 'An access point; its wireless clients are not listed' },
  unused: { label: 'Unused', color: 'grey', hint: 'No link and no device for 30 days' },
  idle: { label: 'Empty', color: 'grey', hint: 'Nothing connected now' },
  new: { label: 'New', color: 'grey', hint: 'Not watched long enough to tell' }
}

export const NOTE_KINDS = ['auto', 'static', 'dynamic', 'uplink', 'unused']
export const NOTE_KIND_ITEMS = [
  { value: 'auto', title: 'Decide from what is seen' },
  { value: 'static', title: 'Static: one fixed device' },
  { value: 'dynamic', title: 'Dynamic: hot desk, meeting room' },
  { value: 'uplink', title: 'Uplink' },
  { value: 'unused', title: 'Unused' }
]

export const LABEL_MAX = 64

// A cloud's "I don't know" is not a name.
const NO_CLASS = /^(unclassified|unknown)$/i
const knownOs = (profile) => (profile?.os && !NO_CLASS.test(profile.os) ? profile.os : null)

/** The best short name for a client: hostname, LLDP name, what the cloud classifies it as, vendor, then MAC. */
export function clientTitle(client) {
  if (!client) return ''
  return client.hostname || client.lldp?.sysName || knownOs(client.profile) || client.vendor || client.mac
}

/** "Aruba Central classifies this as Cisco IP Phone (VoIP Phone)": cloud profiling is evidence, not fact. */
export function profileText(profile) {
  if (!knownOs(profile) && !profile?.function) return ''
  const os = knownOs(profile)
  const what = [os, profile.function && profile.function !== os ? `(${profile.function})` : null].filter(Boolean).join(' ')
  return profile.source ? `${profile.source} classifies this as ${what}` : what
}

/** "Confirmed 5 min ago", "Gone 2 d ago: port went down", "Stale: no good read for 2 h". */
export function freshnessText(client, now = Date.now()) {
  const f = client?.freshness
  const since = client?.since ? timeAgo(client.since, now) : null
  if (f === 'gone') {
    const reason = GONE_REASONS[client.goneReason]
    return `Gone${since ? ` ${since}` : ''}${reason ? `: ${reason}` : ''}`
  }
  if (f === 'stale') return since ? `Stale: no good read since ${since}` : 'Stale: never read successfully'
  if (f === 'unconfirmed') return `Not in the last ${client.missedReads || 2} reads; last seen ${since || 'earlier'}`
  return since ? `Confirmed ${since}` : 'Confirmed'
}

/** Port label lookup for other views: matches the API's port key or the device's own spelling. */
export function portKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, '')
}

/** Names of the read sources in the Ports tab's sentences. */
// device-rest and ssh are both the switch's own tables (REST/NETCONF or the CLI).
export const READ_SOURCE_NAMES = { 'device-rest': 'the switch', ssh: 'the switch', cloud: 'its cloud' }

/** Why client collection is off (view.collection), or null while it is on. */
export function collectionOffText(collection) {
  if (!collection || collection.enabled) return null
  return collection.reason === 'server'
    ? 'Client collection is turned off on the server. What is shown here is what was last read.'
    : 'Client collection is turned off in Settings. What is shown here is what was last read.'
}

const INTERVAL_CHOICES_MIN = [5, 10, 15, 30, 60, 120, 240, 360, 720, 1440]
const intervalTitle = (min) => {
  if (min < 60) return `${min} minutes`
  const h = min / 60
  return Number.isInteger(h) ? `${h} hour${h === 1 ? '' : 's'}` : `${min} minutes`
}

/**
 * Choices for the collection interval, within the server's limits; a saved
 * value that isn't one of the usual choices (set through the environment) is
 * offered too, so the form never shows a blank.
 */
export function intervalItemsFor(currentMs, limits = null) {
  const min = (limits?.minIntervalMs ?? 300000) / 60000
  const max = (limits?.maxIntervalMs ?? 86400000) / 60000
  const minutes = new Set(INTERVAL_CHOICES_MIN.filter((m) => m >= min && m <= max))
  if (currentMs) minutes.add(Math.round(currentMs / 60000))
  return [...minutes].sort((a, b) => a - b).map((m) => ({ value: m * 60000, title: intervalTitle(m) }))
}

/**
 * Whether the switch's connected devices can be read, from the Ports view's
 * `sources` plan (backend services/ports/client-sources.js).
 * @param sources        view.sources: { supported, platform, sources: [{ source, ready, note }] }
 * @param platformLabel  the platform's display name
 * @returns {{ canRead: boolean, message: string|null, notes: string[] }}
 *   message: why nothing can be read (null when something can);
 *   notes: one line per source that can't be read; one that only lacks its IP
 *   address or credential (`missing`) is left to accessProblemBanner()
 */
export function readAvailability(sources, platformLabel = null) {
  if (!sources) return { canRead: true, message: null, notes: [] }
  if (!sources.supported) {
    return {
      canRead: false,
      message: `NetHelper can't read connected devices from ${platformLabel || sources.platform || 'these'} switches yet. Labels and notes still work on the ports listed here.`,
      notes: []
    }
  }
  // Two direct transports of one switch (Junos: NETCONF, then SSH) need the same thing: say it once.
  const notes = [...new Set((sources.sources || [])
    .filter((s) => !s.ready && s.note && !s.missing)
    .map((s) => `${READ_SOURCE_NAMES[s.source] || s.source}: ${s.note}`))]
  const canRead = (sources.sources || []).some((s) => s.ready)
  return {
    canRead,
    message: canRead ? null : `Connected devices can't be read yet${notes.length ? ` (${notes.join('; ')})` : ''}.`,
    notes
  }
}

const REFUSED = {
  rejected: {
    title: 'The switch rejected its device credential',
    what: 'refused the username or password',
    fix: 'Check its username and password, or link another one.'
  },
  'enable-refused': {
    title: 'The switch refused the enable secret',
    what: "refused the credential's enable secret",
    fix: 'Check its enable secret, or link another one.'
  },
  incomplete: {
    title: 'The device credential is incomplete',
    what: "couldn't be signed in to: the credential needs both a username and a password",
    fix: 'Add what is missing, or link another one.'
  }
}

/**
 * The Ports tab's banner about the switch's IP address or credential, from
 * view.accessProblem (backend client-sources.js accessProblem()), or null.
 * The credential named is the one linked now, so the text doesn't claim it is
 * the one the last read used.
 * @returns {null|{ type, title, lines: string[], actions: { action, label }[] }}
 *   action: 'edit-device' | 'edit-credential'
 */
export function accessProblemBanner(problem, { canEdit = false, now = Date.now() } = {}) {
  if (!problem) return null
  const { code, missing = [], credential, at, cloudCovers } = problem
  const type = !cloudCovers ? 'error' : (code === 'missing' ? 'info' : 'warning')
  const effect = cloudCovers
    ? 'Connected devices below come from its cloud only.'
    : 'Until this is fixed, connected devices here are not updated.'

  if (code === 'missing') {
    const noIp = missing.includes('ip')
    const noCredential = missing.includes('credential')
    const fix = [noIp && 'set its IP address', noCredential && 'link a device credential'].filter(Boolean).join(' and ')
    return {
      type,
      title: noIp && noCredential
        ? 'This switch has no IP address and no device credential'
        : (noIp ? 'This switch has no IP address' : 'No device credential linked'),
      lines: [
        `NetHelper can't sign in to this switch, so its own MAC, ARP and PoE tables aren't read. ${effect}`,
        canEdit ? `To fix it, ${fix}.` : `Ask an operator or admin to ${fix}.`
      ],
      actions: canEdit ? [{ action: 'edit-device', label: noCredential && !noIp ? 'Link credential' : 'Edit device' }] : []
    }
  }

  const text = REFUSED[code]
  if (!text) return null
  const others = (credential?.deviceCount || 1) - 1
  const lines = [`At the last read${at ? `, ${timeAgo(at, now)},` : ''} the switch ${text.what}. ${effect}`]
  if (credential) {
    lines.push(`Linked credential: ${credential.name}${others > 0 ? `, also used by ${others} other device${others === 1 ? '' : 's'}` : ''}. ${canEdit ? text.fix : 'Ask an operator or admin to check it.'}`)
  }
  return {
    type,
    title: text.title,
    lines,
    actions: canEdit
      ? [...(credential ? [{ action: 'edit-credential', label: 'Edit credential' }] : []), { action: 'edit-device', label: 'Link another' }]
      : []
  }
}
