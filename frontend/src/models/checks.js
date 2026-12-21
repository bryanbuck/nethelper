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
  ntp: { label: 'NTP server', defaultPort: 123 }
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
    ignoreTlsErrors: false
  },
  tls: { serverName: '', warnDays: 21, requireTrusted: false },
  dns: { name: '', recordType: 'A', expect: '' },
  banner: { expect: '' },
  ntp: { maxOffsetMs: 1000 }
}

// Display: icon and a one-line description per type.
export const CHECK_TYPE_INFO = {
  tcp: { icon: 'mdi-lan-connect', description: 'Something accepts connections on the port (a database, RDP, a custom service).' },
  http: { icon: 'mdi-web-check', description: 'A page loads with the expected status, and optionally contains a word.' },
  tls: { icon: 'mdi-certificate-outline', description: 'The certificate is valid and not about to expire.' },
  dns: { icon: 'mdi-dns-outline', description: 'A DNS server answers a lookup, optionally with an expected answer.' },
  banner: { icon: 'mdi-message-text-outline', description: 'The service greets on connect (SMTP 220, SSH, FTP, IMAP), without logging in.' },
  ntp: { icon: 'mdi-clock-check-outline', description: 'An NTP server answers, is synchronized, and its clock agrees with NetHelper\'s.' }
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
    case 'http': return [`expects ${p.expectStatus || '200-399'}`, p.keyword && `contains "${p.keyword}"`].filter(Boolean).join(', ')
    case 'tls': return `warns ${p.warnDays ?? 21} days before expiry${p.serverName ? ` for ${p.serverName}` : ''}`
    case 'dns': return `${p.name} ${p.recordType || 'A'}${p.expect ? ` → ${p.expect}` : ''}`
    case 'banner': return p.expect ? `greeting contains "${p.expect}"` : 'any greeting'
    case 'ntp': return `offset within ${p.maxOffsetMs ?? 1000} ms`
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
