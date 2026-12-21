/**
 * Monitoring tools (ROADMAP item 27): Settings → Monitoring and the device
 * page's "Open in" links. Mirrors backend/src/constants/monitoring.js
 * (parity-tested in tests/unit/monitoring.spec.js).
 */

export const DEVICE_LINK_PLACEHOLDERS = ['id', 'name', 'ip', 'serial', 'mac', 'model', 'location']

export const DEVICE_LINKS = {
  MAX_LINKS: 5,
  MAX_LABEL_LENGTH: 40,
  MAX_URL_LENGTH: 500
}

export const CHECK_STATES = { OK: 0, WARNING: 1, CRITICAL: 2, UNKNOWN: 3 }

// What each placeholder reads from a device row, and how it's described.
const PLACEHOLDER_FIELDS = {
  id: { field: 'id', text: 'NetHelper\'s device id' },
  name: { field: 'name', text: 'device name' },
  ip: { field: 'ipAddress', text: 'IP address' },
  serial: { field: 'serial', text: 'serial number' },
  mac: { field: 'macAddress', text: 'MAC address' },
  model: { field: 'model', text: 'model' },
  location: { field: 'location', text: 'location or site' }
}

export const PLACEHOLDER_HELP = DEVICE_LINK_PLACEHOLDERS.map((p) => ({ placeholder: `{{${p}}}`, text: PLACEHOLDER_FIELDS[p].text }))

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g

/**
 * Fill a link template with a device's values, each URL-encoded.
 * @returns {{ url: string|null, missing: string[] }} url null when the device
 *   lacks a value the template needs (missing names them) or it isn't http(s)
 */
export function fillDeviceLink (template, device) {
  const missing = []
  const url = String(template || '').replace(PLACEHOLDER, (whole, name) => {
    const spec = PLACEHOLDER_FIELDS[name]
    const value = spec ? device?.[spec.field] : null
    if (value === null || value === undefined || value === '') {
      missing.push(spec ? spec.text : name)
      return ''
    }
    return encodeURIComponent(String(value))
  })
  if (missing.length) return { url: null, missing }
  if (!/^https?:\/\//i.test(url)) return { url: null, missing: [] }
  return { url, missing: [] }
}

/** The device page's menu: one entry per configured link. */
export function deviceLinksFor (links, device) {
  return (links || []).map((link) => ({ label: link.label, template: link.url, ...fillDeviceLink(link.url, device) }))
}

/** Problems with a template before saving (the server checks the same). */
export function templateProblem (url) {
  const text = String(url || '').trim()
  if (!text) return 'A URL is required'
  if (text.length > DEVICE_LINKS.MAX_URL_LENGTH) return `At most ${DEVICE_LINKS.MAX_URL_LENGTH} characters`
  if (!/^https?:\/\//i.test(text)) return 'Start with http:// or https://'
  const unknown = [...text.matchAll(PLACEHOLDER)].map((m) => m[1]).find((p) => !DEVICE_LINK_PLACEHOLDERS.includes(p))
  if (unknown) return `Unknown placeholder {{${unknown}}}`
  return null
}

/** The endpoints a monitoring tool reads, against this page's origin. */
export function metricsEndpoints (origin) {
  const base = String(origin || '').replace(/\/+$/, '')
  return [
    { path: '/metrics', url: `${base}/metrics`, text: 'Prometheus text: Prometheus, VictoriaMetrics, Grafana Alloy, Zabbix (HTTP agent)' },
    { path: '/metrics/inventory', url: `${base}/metrics/inventory`, text: 'The device list as JSON, for Zabbix discovery and other inventories' },
    { path: '/metrics/check', url: `${base}/metrics/check`, text: 'A Nagios plugin result, for Nagios, Icinga and Naemon (check_nethelper)' }
  ]
}
