/**
 * Service checks: user-defined tests that a destination answers (a TCP port,
 * a web page, a TLS certificate, a DNS server, a service greeting, an NTP
 * server), run from the NetHelper server. The value lists mirror
 * backend/src/constants/checks.js (parity-tested).
 */

export const CHECK_TYPES = {
  tcp: { label: 'TCP port', defaultPort: null },
  http: { label: 'Web page', defaultPort: 443 },
  tls: { label: 'TLS certificate', defaultPort: 443 },
  dns: { label: 'DNS server', defaultPort: 53 },
  banner: { label: 'Service greeting', defaultPort: 25 },
  ntp: { label: 'NTP server', defaultPort: 123 },
  radius: { label: 'RADIUS server', defaultPort: 1812 }
}
export const CHECK_TYPE_IDS = Object.keys(CHECK_TYPES)

export const CHECK_STATUSES = ['up', 'degraded', 'down', 'unknown', 'paused']
export const CHECK_INTERVALS = [30, 60, 300, 900, 3600]
export const DEFAULT_INTERVAL = 60
export const MAX_TIMEOUT_SECONDS = 30
export const DEFAULT_TIMEOUT_SECONDS = 10
export const MAX_FAILURES_TO_DOWN = 5
export const DEFAULT_FAILURES_TO_DOWN = 2
export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'TXT']
export const HTTP_SCHEMES = ['https', 'http']
export const HTTP_AUTH_TYPES = ['none', 'basic', 'bearer', 'header']
// The one param per type holding a secret: returned as SECRET_MASK, kept on a
// save only while the check goes to the same place (backend check-secrets.js).
export const SECRET_PARAMS = { http: 'authSecret', radius: 'secret' }
export const SECRET_MASK = '***'
export const CHECK_ALERT_DELAYS = [0, 300, 900, 3600]
export const CHECK_FAILED_RULE = 'check.failed'
export const CERT_EXPIRING_RULE = 'check.cert-expiring'

export const PARAM_DEFAULTS = {
  tcp: {},
  http: {
    scheme: 'https',
    path: '/',
    expectStatus: '200-399',
    keyword: '',
    maxResponseMs: null,
    followRedirects: false,
    ignoreTlsErrors: false,
    authType: 'none',
    authUser: '',
    authHeader: '',
    authSecret: ''
  },
  tls: { serverName: '', warnDays: 21, requireTrusted: false },
  dns: { name: '', recordType: 'A', expect: '' },
  banner: { expect: '' },
  ntp: { maxOffsetMs: 1000 },
  radius: { secret: '' }
}

// Display: icon and a one-line description per type.
export const CHECK_TYPE_INFO = {
  tcp: { icon: 'mdi-lan-connect', description: 'Something accepts connections on the port (a database, RDP, a custom service).' },
  http: { icon: 'mdi-web-check', description: 'A page loads with the expected status, and optionally contains a word.' },
  tls: { icon: 'mdi-certificate-outline', description: 'The certificate is valid and not about to expire.' },
  dns: { icon: 'mdi-dns-outline', description: 'A DNS server answers a lookup, optionally with an expected answer.' },
  banner: { icon: 'mdi-message-text-outline', description: 'The service greets on connect (SMTP 220, SSH, FTP, IMAP), without logging in.' },
  ntp: { icon: 'mdi-clock-check-outline', description: 'An NTP server answers, is synchronized, and its clock agrees with NetHelper\'s.' },
  radius: { icon: 'mdi-shield-key-outline', description: 'A RADIUS server answers a signed Status-Server request (Wi-Fi and VPN sign-ins depend on it).' }
}

// How a web page check signs in.
export const AUTH_OPTIONS = [
  { value: 'none', title: 'No sign-in' },
  { value: 'basic', title: 'User name and password (Basic)' },
  { value: 'bearer', title: 'Bearer token' },
  { value: 'header', title: 'Custom header (an API key)' }
]
/** The secret field's label for a web page's sign-in, or a RADIUS check. */
export function secretLabel(type, params = {}) {
  if (type === 'radius') return 'Shared secret'
  return { basic: 'Password', bearer: 'Token', header: 'Header value' }[params.authType] || null
}

export const CHECK_STATUS_INFO = {
  up: { label: 'Up', color: 'success', icon: 'mdi-check-circle' },
  degraded: { label: 'Degraded', color: 'warning', icon: 'mdi-alert-circle' },
  down: { label: 'Down', color: 'error', icon: 'mdi-close-circle' },
  unknown: { label: 'Not run yet', color: 'grey', icon: 'mdi-help-circle-outline' },
  paused: { label: 'Paused', color: 'grey', icon: 'mdi-pause-circle-outline' }
}

export const checkTypeLabel = (type) => CHECK_TYPES[type]?.label || type
export const checkTypeInfo = (type) => ({ label: checkTypeLabel(type), ...(CHECK_TYPE_INFO[type] || { icon: 'mdi-help-circle-outline', description: '' }) })
export const checkStatusInfo = (status) => CHECK_STATUS_INFO[status] || CHECK_STATUS_INFO.unknown

export const typeOptions = () => CHECK_TYPE_IDS.map((value) => ({ value, title: checkTypeLabel(value), icon: CHECK_TYPE_INFO[value].icon, subtitle: CHECK_TYPE_INFO[value].description }))
export const statusOptions = () => CHECK_STATUSES.map((value) => ({ value, title: CHECK_STATUS_INFO[value].label }))

export function intervalLabel(seconds) {
  if (seconds < 60) return `${seconds} s`
  if (seconds < 3600) return `${seconds / 60} min`
  return `${seconds / 3600} h`
}
export const intervalOptions = () => CHECK_INTERVALS.map((value) => ({ value, title: `Every ${intervalLabel(value)}` }))

// A select can't hold null: 'rule' stands for "the rule's settle time".
export const RULE_DELAY = 'rule'
export const ALERT_DELAY_OPTIONS = [
  { value: RULE_DELAY, title: 'Rule default', subtitle: 'At once unless changed under Settings → Alerts' },
  { value: 0, title: 'As soon as it is down', subtitle: 'After the failures in a row above' },
  { value: 300, title: 'After 5 minutes down' },
  { value: 900, title: 'After 15 minutes down' },
  { value: 3600, title: 'After an hour down' }
]
export const delayToPicker = (seconds) => (CHECK_ALERT_DELAYS.includes(seconds) ? seconds : RULE_DELAY)
export const pickerToDelay = (value) => (value === RULE_DELAY ? null : value)

/** The port a check uses when none is given (the backend's defaultPort). */
export function defaultPort(type, params = {}) {
  if (type === 'http') return params.scheme === 'http' ? 80 : 443
  return CHECK_TYPES[type]?.defaultPort ?? null
}

/** "host:port" as checked; the device's address when the check has no host. */
export function targetText(check) {
  const host = check?.host || check?.target || check?.device?.ipAddress
  if (!host) return check?.deviceId ? '(device has no IP)' : '(no address)'
  const shown = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  if (check.type === 'http') {
    const params = check.params || {}
    const scheme = params.scheme || 'https'
    const port = check.port && check.port !== defaultPort('http', params) ? `:${check.port}` : ''
    return `${scheme}://${shown}${port}${params.path || '/'}`
  }
  return check.port ? `${shown}:${check.port}` : shown
}

/** What a check tests, in a few words, beyond its target. */
export function checkSummary(check) {
  const p = check?.params || {}
  switch (check?.type) {
    case 'http': return [
      `expects ${p.expectStatus || '200-399'}`,
      p.keyword && `contains "${p.keyword}"`,
      p.authType && p.authType !== 'none' && `signs in (${{ basic: 'Basic', bearer: 'token', header: p.authHeader || 'header' }[p.authType]})`
    ].filter(Boolean).join(', ')
    case 'tls': return `warns ${p.warnDays ?? 21} days before expiry${p.serverName ? ` for ${p.serverName}` : ''}`
    case 'dns': return `${p.name} ${p.recordType || 'A'}${p.expect ? ` → ${p.expect}` : ''}`
    case 'banner': return p.expect ? `greeting contains "${p.expect}"` : 'any greeting'
    case 'ntp': return `offset within ${p.maxOffsetMs ?? 1000} ms`
    case 'radius': return 'Status-Server, signed'
    default: return 'port open'
  }
}

/**
 * Split a pasted URL into the form's fields: { scheme, host, port, path }.
 * Null when it isn't an http(s) URL.
 */
export function parseUrl(value) {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null
  const scheme = url.protocol.slice(0, -1)
  return {
    scheme,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : defaultPort('http', { scheme }),
    path: `${url.pathname || '/'}${url.search || ''}`
  }
}

/** A new, empty form for a type (optionally on a device). */
export function blankCheck(type = 'http', deviceId = null) {
  return {
    name: '',
    type,
    deviceId,
    host: '',
    port: defaultPort(type, PARAM_DEFAULTS[type]),
    params: { ...PARAM_DEFAULTS[type] },
    intervalSeconds: DEFAULT_INTERVAL,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    failuresToDown: DEFAULT_FAILURES_TO_DOWN,
    enabled: true,
    alertWhenFailing: true,
    alertDelaySeconds: null,
    // Decides its watched device's status (one check per device)
    decidesStatus: false
  }
}

/** A device's checks as a chip: { text, color } or null when it has none. */
export function deviceChecksChip(checks = []) {
  if (!checks.length) return null
  const failing = checks.filter((c) => c.status === 'down').length
  const degraded = checks.filter((c) => c.status === 'degraded').length
  if (failing) return { text: `${failing} of ${checks.length} check${checks.length === 1 ? '' : 's'} failing`, color: 'error' }
  if (degraded) return { text: `${degraded} of ${checks.length} check${checks.length === 1 ? '' : 's'} degraded`, color: 'warning' }
  return { text: `${checks.length} check${checks.length === 1 ? '' : 's'} passing`, color: 'success' }
}

/** What the last run saw, as labelled lines (certificate, answers, clock). */
export function resultDataLines(check) {
  const d = check?.lastData
  if (!d) return []
  const lines = []
  const add = (title, value) => value != null && value !== '' && lines.push({ title, value: String(value) })
  if (check.type === 'tls') {
    add('Certificate', [d.subject, d.issuer && `issued by ${d.issuer}`].filter(Boolean).join(', '))
    add('Valid', d.validFrom && d.validTo ? `${d.validFrom.slice(0, 10)} to ${d.validTo.slice(0, 10)} (${d.daysLeft} days left)` : null)
    add('Names', d.altNames)
    add('Trusted', d.trusted == null ? null : (d.trusted ? 'Yes' : `No${d.trustError ? ` (${d.trustError})` : ''}`))
    add('Protocol', d.protocol)
  } else if (check.type === 'dns') {
    add('Answers', d.answers?.length ? d.answers.join(', ') : null)
    add('Server answered', d.rcode || null)
  } else if (check.type === 'ntp') {
    add('Stratum', d.stratum)
    add('Reference', d.refId)
    add('Offset', d.offsetMs != null ? `${d.offsetMs > 0 ? '+' : ''}${d.offsetMs} ms` : null)
    add('Round trip', d.delayMs != null ? `${d.delayMs} ms` : null)
  } else if (check.type === 'http') {
    add('Redirected to', d.finalUrl)
    add('Size', d.bytes != null ? `${d.bytes} bytes` : null)
  } else if (check.type === 'banner') {
    add('Greeting', d.greeting)
  } else if (check.type === 'radius') {
    add('Answer', d.reply)
  }
  if (d.address && d.address !== (check.host || check.device?.ipAddress)) add('Address', d.address)
  return lines
}

/**
 * Apply rows from the server (a `checks:updated` broadcast, a save, a run)
 * to a loaded list by id. A row the list doesn't hold is added only with
 * `add` (a broadcast for a check another filter hides stays out). Fields the
 * update lacks (its device) keep their loaded values.
 */
export function mergeChecks(list, updates, { add = false } = {}) {
  const byId = new Map(list.map((row) => [row.id, row]))
  const out = [...list]
  for (const update of updates || []) {
    if (!update?.id) continue
    const current = byId.get(update.id)
    if (current) {
      const merged = { ...current, ...update, device: update.device !== undefined ? update.device : current.device }
      out[out.indexOf(current)] = merged
      byId.set(update.id, merged)
    } else if (add) {
      out.push(update)
      byId.set(update.id, update)
    }
  }
  return out
}

// ---- History (backend checks/check-rollup.service.js, device-history.service.js) ----

// Ranges of the /checks details chart.
export const CHECK_HISTORY_RANGES = [
  { value: '24h', label: '24 hours', short: '24h' },
  { value: '7d', label: '7 days', short: '7d' },
  { value: '30d', label: '30 days', short: '30d' }
]

// A check lane's state as the History tab colors it (its status-lane classes).
const LANE_STATE_CLASS = { up: 'online', degraded: 'warning', down: 'offline', paused: 'removed', unknown: 'unknown' }
export const checkLaneClass = (state) => `state-${LANE_STATE_CLASS[state] || 'unknown'}`

/**
 * An hourly check point ({ at, runs, up, degraded, down, minMs, avgMs, maxMs })
 * in the ping history's shape, so the Response time lane's helpers
 * (models/ping-history.js rttGroup/rttColumn/rttScale) draw it: a failed run
 * is a ping without a reply. Pure.
 */
export function checkLatencyPoint(p) {
  const runs = p?.runs || 0
  const down = p?.down || 0
  return {
    at: p.at,
    checks: runs,
    answered: runs - down,
    offline: down,
    degraded: p?.degraded || 0,
    lossPct: runs ? Math.round((down / runs) * 1000) / 10 : null,
    minMs: p?.minMs ?? null,
    avgMs: p?.avgMs ?? null,
    maxMs: p?.maxMs ?? null
  }
}

const msOf = (v) => (v == null ? '—' : v < 1 ? '<1 ms' : `${v} ms`)

/** Tooltip lines for a check latency column (one hour or grouped), after the time line. */
export function checkLatencyLines(point) {
  if (!point?.checks) return ['Not run in this time']
  const lines = []
  if (point.answered && point.avgMs != null) lines.push(`Average ${msOf(point.avgMs)} (min ${msOf(point.minMs)}, max ${msOf(point.maxMs)})`)
  if (point.avgHighMs != null && point.hours > 1) lines.push(`Hourly averages ${msOf(point.avgLowMs)} to ${msOf(point.avgHighMs)} over ${point.hours} hours`)
  const failed = point.checks - point.answered
  lines.push(failed
    ? `${failed} of ${point.checks} run${point.checks === 1 ? '' : 's'} failed (${point.lossPct}%)`
    : `All ${point.checks} run${point.checks === 1 ? '' : 's'} passed`)
  if (point.downHours) lines.push(`Every run failed in ${point.downHours} of ${point.hours} hours`)
  return lines
}

/** Tooltip lines for a segment of a check's History lane, after the caller's time line. */
export function checkSegmentLines(lane, seg) {
  if (seg.state === 'unknown') return [`${lane.label}: no result`]
  const info = checkStatusInfo(seg.state)
  return [
    `${lane.label}: ${info.label}`,
    ...(seg.message ? [seg.message] : []),
    ...(seg.latencyMs != null && seg.state !== 'down' && seg.state !== 'paused' ? [`${seg.latencyMs} ms`] : []),
    ...(lane.decides ? ['Decides the device\'s status'] : [])
  ]
}

/** Availability over a history's totals: { text, color }. 100% only without a failed run. */
export function checkAvailabilityInfo(totals) {
  if (!totals?.runs) return { text: 'No runs', color: 'medium-emphasis' }
  const pct = totals.availabilityPct
  const text = pct === 100 && totals.down > 0 ? '99.9%' : `${pct}%`
  return { text, color: pct >= 99 ? 'success' : pct >= 95 ? 'warning' : 'error' }
}

// ---- Bulk actions (POST /checks/bulk) ----
const BULK_DONE = {
  run: (n) => `Started ${n} check${n === 1 ? '' : 's'}`,
  pause: (n) => `Paused ${n} check${n === 1 ? '' : 's'}`,
  resume: (n) => `Resumed ${n} check${n === 1 ? '' : 's'}`,
  'alerts-on': (n) => `Alerts on for ${n} check${n === 1 ? '' : 's'}`,
  'alerts-off': (n) => `Alerts off for ${n} check${n === 1 ? '' : 's'}`,
  delete: (n) => `Deleted ${n} check${n === 1 ? '' : 's'}`
}

/** The status-bar line for a bulk result: what was done, and why the rest wasn't. */
export function bulkResultText({ action, done = 0, skipped = [] } = {}) {
  const head = (BULK_DONE[action] || ((n) => `${n} done`))(done)
  if (!skipped.length) return head
  const reasons = [...new Set(skipped.map((s) => s.reason))]
  return `${head}; ${skipped.length} skipped (${reasons.slice(0, 2).join('; ')}${reasons.length > 2 ? '; …' : ''})`
}

// ---- Starting a check from somewhere else (Discovery, a port sighting, Where is…, Watch) ----

// Open ports that suggest a check type, most useful first.
const PORT_SUGGESTIONS = [
  { ports: [443, 8443], suggest: (port) => [{ type: 'http', port, params: { scheme: 'https' } }, { type: 'tls', port }] },
  { ports: [80, 8080, 8000], suggest: (port) => [{ type: 'http', port, params: { scheme: 'http' } }] },
  { ports: [22, 21, 25, 110, 143, 587], suggest: (port) => [{ type: 'banner', port }] },
  { ports: [636, 993, 995, 465], suggest: (port) => [{ type: 'tls', port }] }
]

/**
 * Check types worth offering for a host's open ports (nmap's, from
 * Discovery): 443 gives a web page and its certificate, 22 a greeting, any
 * other port a plain port check. Pure.
 * @returns {Array<{ type, port, params?, label }>}
 */
export function suggestChecks(openPorts = []) {
  const ports = [...new Set((openPorts || []).map(Number).filter((p) => Number.isInteger(p) && p > 0))].sort((a, b) => a - b)
  const out = []
  const seen = new Set()
  const push = (s) => {
    const key = `${s.type}:${s.port}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ ...s, label: `${checkTypeLabel(s.type)} (${s.port})` })
  }
  for (const rule of PORT_SUGGESTIONS) for (const port of ports) if (rule.ports.includes(port)) rule.suggest(port).forEach(push)
  for (const port of ports) if (!out.some((s) => s.port === port)) push({ type: 'tcp', port })
  return out.slice(0, 8)
}

/**
 * A new check's form from a seed: { deviceId? (a watched device: the check
 * uses its address), host?, name?, openPorts? }. Starts on the first
 * suggestion, else a web page. Pure.
 * @returns {{ check: Object, suggestions: Array }}
 */
export function seedCheck(seed = {}) {
  const suggestions = suggestChecks(seed.openPorts)
  const first = suggestions[0]
  const check = applySuggestion(blankCheck(first?.type || 'http', seed.deviceId || null), first)
  if (!seed.deviceId) check.host = seed.host || ''
  const base = seedName(seed)
  if (base) check.name = `${base} ${checkTypeLabel(check.type).toLowerCase()}`.slice(0, 100)
  return { check, suggestions }
}

/** What a seeded check's name starts with: the seed's name, else the host it goes to. Pure. */
export function seedName(seed = {}) {
  return seed.name || (seed.deviceId ? '' : seed.host || '')
}

/** The form switched to a suggestion's type, port and params (name and target kept). Pure. */
export function applySuggestion(form, suggestion) {
  if (!suggestion) return form
  const params = { ...PARAM_DEFAULTS[suggestion.type], ...(suggestion.params || {}) }
  return { ...form, type: suggestion.type, port: suggestion.port, params }
}

/** A check's seed from a Port Identity client: on its watched device when it is one, else on its address. Pure. */
export function clientCheckSeed(client) {
  if (client?.watched?.id) return { deviceId: client.watched.id, name: client.watched.name }
  return { host: client?.ip || '', name: client?.hostname || client?.lldp?.sysName || '' }
}
