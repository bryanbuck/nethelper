import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import {
  CHECK_TYPES, CHECK_TYPE_IDS, CHECK_STATUSES, CHECK_INTERVALS, DEFAULT_INTERVAL, MAX_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS,
  MAX_FAILURES_TO_DOWN, DEFAULT_FAILURES_TO_DOWN, DNS_RECORD_TYPES, HTTP_SCHEMES, PARAM_DEFAULTS, CHECK_FAILED_RULE,
  CERT_EXPIRING_RULE, CHECK_ALERT_DELAYS, CHECK_TYPE_INFO, CHECK_STATUS_INFO, ALERT_DELAY_OPTIONS, RULE_DELAY,
  targetText, checkSummary, parseUrl, blankCheck, defaultPort, deviceChecksChip, mergeChecks, resultDataLines,
  delayToPicker, pickerToDelay, suggestChecks, seedCheck, applySuggestion, clientCheckSeed, checkLatencyPoint, checkLatencyLines,
  checkLaneClass, checkSegmentLines, checkAvailabilityInfo, bulkResultText, SECRET_PARAMS, SECRET_MASK, HTTP_AUTH_TYPES, AUTH_OPTIONS, secretLabel
} from '@/models/checks'
import { ALERT_RULE_LABELS } from '@/models/alerts'
import { activityInfo } from '@/models/activity'

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/constants/checks.js')

describe('checks: parity with the backend', () => {
  it('has the same types, statuses, limits, params and rules', () => {
    expect(CHECK_TYPES).toEqual(backend.CHECK_TYPES)
    expect(CHECK_TYPE_IDS).toEqual(backend.CHECK_TYPE_IDS)
    expect(CHECK_STATUSES).toEqual(backend.CHECK_STATUSES)
    expect(CHECK_INTERVALS).toEqual(backend.CHECK_INTERVALS)
    expect(DEFAULT_INTERVAL).toBe(backend.DEFAULT_INTERVAL)
    expect(MAX_TIMEOUT_SECONDS).toBe(backend.MAX_TIMEOUT_SECONDS)
    expect(DEFAULT_TIMEOUT_SECONDS).toBe(backend.DEFAULT_TIMEOUT_SECONDS)
    expect(MAX_FAILURES_TO_DOWN).toBe(backend.MAX_FAILURES_TO_DOWN)
    expect(DEFAULT_FAILURES_TO_DOWN).toBe(backend.DEFAULT_FAILURES_TO_DOWN)
    expect(DNS_RECORD_TYPES).toEqual(backend.DNS_RECORD_TYPES)
    expect(HTTP_SCHEMES).toEqual(backend.HTTP_SCHEMES)
    expect(PARAM_DEFAULTS).toEqual(backend.PARAM_DEFAULTS)
    expect(CHECK_FAILED_RULE).toBe(backend.CHECK_FAILED_RULE)
    expect(CERT_EXPIRING_RULE).toBe(backend.CERT_EXPIRING_RULE)
    expect(CHECK_ALERT_DELAYS).toEqual(backend.CHECK_ALERT_DELAYS)
  })

  it('describes every type and status, and labels both alert rules', () => {
    expect(Object.keys(CHECK_TYPE_INFO)).toEqual(CHECK_TYPE_IDS)
    expect(Object.keys(CHECK_STATUS_INFO)).toEqual(CHECK_STATUSES)
    expect(ALERT_RULE_LABELS[CHECK_FAILED_RULE]).toBeTruthy()
    expect(ALERT_RULE_LABELS[CERT_EXPIRING_RULE]).toBeTruthy()
    expect(ALERT_DELAY_OPTIONS.map((o) => o.value)).toEqual([RULE_DELAY, ...CHECK_ALERT_DELAYS])
    expect(delayToPicker(null)).toBe(RULE_DELAY)
    expect(pickerToDelay(RULE_DELAY)).toBeNull()
    expect(pickerToDelay(300)).toBe(300)
  })
})

describe('targetText and checkSummary', () => {
  it('reads like what is checked', () => {
    expect(targetText({ type: 'tcp', host: '10.0.0.5', port: 5432 })).toBe('10.0.0.5:5432')
    expect(targetText({ type: 'http', host: 'portal.example.test', port: 443, params: { scheme: 'https', path: '/login' } }))
      .toBe('https://portal.example.test/login')
    expect(targetText({ type: 'http', host: 'ui.lan', port: 8080, params: { scheme: 'http', path: '/' } })).toBe('http://ui.lan:8080/')
    expect(targetText({ type: 'dns', host: null, port: 53, device: { ipAddress: 'fd00::53' } })).toBe('[fd00::53]:53')
    expect(targetText({ type: 'tcp', host: null, deviceId: 'd1', port: 22 })).toBe('(device has no IP)')
    expect(checkSummary({ type: 'dns', params: { name: 'a.test', recordType: 'MX', expect: 'mx1' } })).toBe('a.test MX → mx1')
    expect(checkSummary({ type: 'http', params: { expectStatus: '200', keyword: 'Hi' } })).toBe('expects 200, contains "Hi"')
  })
})

describe('parseUrl', () => {
  it('splits a pasted URL into the form fields', () => {
    expect(parseUrl('https://portal.example.test/login?next=1')).toEqual({ scheme: 'https', host: 'portal.example.test', port: 443, path: '/login?next=1' })
    expect(parseUrl('http://[fd00::8]:8080')).toEqual({ scheme: 'http', host: 'fd00::8', port: 8080, path: '/' })
    expect(parseUrl('portal.example.test')).toBeNull()
    expect(parseUrl('ftp://files.example.test')).toBeNull()
  })
})

describe('blankCheck and defaultPort', () => {
  it('starts from the type defaults', () => {
    expect(blankCheck('dns', 'd1')).toMatchObject({ type: 'dns', deviceId: 'd1', port: 53, params: PARAM_DEFAULTS.dns, intervalSeconds: 60 })
    expect(blankCheck('tcp').port).toBeNull()
    expect(defaultPort('http', { scheme: 'http' })).toBe(80)
  })
})

describe('deviceChecksChip', () => {
  it('leads with failures, then degraded, then passing', () => {
    expect(deviceChecksChip([])).toBeNull()
    expect(deviceChecksChip([{ status: 'down' }, { status: 'up' }])).toEqual({ text: '1 of 2 checks failing', color: 'error' })
    expect(deviceChecksChip([{ status: 'degraded' }])).toEqual({ text: '1 of 1 check degraded', color: 'warning' })
    expect(deviceChecksChip([{ status: 'up' }, { status: 'up' }])).toEqual({ text: '2 checks passing', color: 'success' })
  })
})

describe('mergeChecks', () => {
  it('patches rows by id, keeps a loaded device, and adds only when asked', () => {
    const list = [{ id: 'a', status: 'up', device: { id: 'd1', name: 'Web' } }]
    const merged = mergeChecks(list, [{ id: 'a', status: 'down' }, { id: 'b', status: 'up' }])
    expect(merged).toEqual([{ id: 'a', status: 'down', device: { id: 'd1', name: 'Web' } }])
    expect(mergeChecks(list, [{ id: 'b', status: 'up' }], { add: true }).map((r) => r.id)).toEqual(['a', 'b'])
    expect(list[0].status).toBe('up')
  })
})

describe('resultDataLines', () => {
  it('shows what a TLS run saw', () => {
    const lines = resultDataLines({
      type: 'tls',
      host: 'portal.example.test',
      lastData: { subject: 'portal.example.test', issuer: 'Example CA', validFrom: '2026-01-01T00:00:00Z', validTo: '2027-01-01T00:00:00Z', daysLeft: 15, trusted: false, trustError: 'SELF_SIGNED' }
    })
    expect(lines.map((l) => l.title)).toEqual(['Certificate', 'Valid', 'Trusted'])
    expect(lines[1].value).toBe('2026-01-01 to 2027-01-01 (15 days left)')
    expect(resultDataLines({ type: 'tcp' })).toEqual([])
  })
})

describe('activity', () => {
  it('reads a check change and folds repeats', () => {
    const info = activityInfo({ kind: 'check', checkName: 'Portal', checkType: 'http', status: 'down', previous: 'up', message: 'HTTP 502', at: '2026-12-17T10:00:00Z' })
    expect(info).toMatchObject({ label: 'Portal is down', color: 'error', link: { path: '/checks' } })
    expect(info.detail).toBe('Web page · was up · HTTP 502')
    const flap = activityInfo({ kind: 'check', checkName: 'Portal', checkType: 'http', status: 'up', count: 3, at: '2026-12-17T10:09:00Z', since: '2026-12-17T10:00:00Z' })
    expect(flap.label).toBe('Portal flapping')
    expect(flap.detail).toMatch(/3 changes in 9 min, now up/)
  })
})

describe('round 2 helpers', () => {
  it('suggests checks from open ports: 443 a page and its certificate, 22 a greeting, others a port', () => {
    expect(suggestChecks([22, 443, 3389]).map((s) => s.label)).toEqual(['Web page (443)', 'TLS certificate (443)', 'Service greeting (22)', 'TCP port (3389)'])
    expect(suggestChecks([])).toEqual([])
    expect(suggestChecks(['80', 'x'])[0]).toMatchObject({ type: 'http', port: 80, params: { scheme: 'http' } })
  })

  it('seeds a form from a host or a watched device', () => {
    const fromHost = seedCheck({ host: '10.0.0.9', name: 'nas', openPorts: [443] })
    expect(fromHost.check).toMatchObject({ type: 'http', host: '10.0.0.9', port: 443, name: 'nas web page', deviceId: null })
    expect(fromHost.suggestions).toHaveLength(2)
    const onDevice = seedCheck({ deviceId: 'd1', name: 'Printer' })
    expect(onDevice.check).toMatchObject({ type: 'http', deviceId: 'd1', host: '', name: 'Printer web page' })
    expect(applySuggestion(fromHost.check, fromHost.suggestions[1])).toMatchObject({ type: 'tls', port: 443, host: '10.0.0.9', params: { warnDays: 21 } })
    expect(seedCheck({ host: '10.0.0.7', openPorts: [22] }).check.name).toBe('10.0.0.7 service greeting')
    expect(clientCheckSeed({ ip: '10.0.0.5', hostname: 'cam', watched: null })).toEqual({ host: '10.0.0.5', name: 'cam' })
    expect(clientCheckSeed({ ip: '10.0.0.5', watched: { id: 'd2', name: 'Cam' } })).toEqual({ deviceId: 'd2', name: 'Cam' })
  })

  it('maps hourly check points onto the ping lane helpers', () => {
    expect(checkLatencyPoint({ at: 'x', runs: 4, up: 2, degraded: 1, down: 1, minMs: 5, avgMs: 9, maxMs: 20 }))
      .toEqual({ at: 'x', checks: 4, answered: 3, offline: 1, degraded: 1, lossPct: 25, minMs: 5, avgMs: 9, maxMs: 20 })
    expect(checkLatencyLines({ checks: 4, answered: 3, lossPct: 25, avgMs: 9, minMs: 5, maxMs: 20 })).toEqual(['Average 9 ms (min 5 ms, max 20 ms)', '1 of 4 runs failed (25%)'])
    expect(checkLatencyLines({ checks: 0 })).toEqual(['Not run in this time'])
    expect(checkLaneClass('degraded')).toBe('state-warning')
    expect(checkLaneClass('paused')).toBe('state-removed')
    expect(checkSegmentLines({ label: 'Web', decides: true }, { state: 'down', message: 'HTTP 502', latencyMs: 30 }))
      .toEqual(['Web: Down', 'HTTP 502', 'Decides the device\'s status'])
    expect(checkAvailabilityInfo({ runs: 10, down: 1, availabilityPct: 100 })).toEqual({ text: '99.9%', color: 'success' })
    expect(checkAvailabilityInfo(null)).toEqual({ text: 'No runs', color: 'medium-emphasis' })
  })

  it('says what a bulk action did and why the rest was skipped', () => {
    expect(bulkResultText({ action: 'pause', done: 2, skipped: [] })).toBe('Paused 2 checks')
    expect(bulkResultText({ action: 'run', done: 1, skipped: [{ id: 'a', reason: 'Turned off' }, { id: 'b', reason: 'Turned off' }] }))
      .toBe('Started 1 check; 2 skipped (Turned off)')
  })

  it('names the secret field and mirrors the secret params', () => {
    expect(SECRET_PARAMS).toEqual(backend.SECRET_PARAMS)
    expect(SECRET_MASK).toBe(backend.SECRET_MASK)
    expect(HTTP_AUTH_TYPES).toEqual(backend.HTTP_AUTH_TYPES)
    expect(AUTH_OPTIONS.map((o) => o.value)).toEqual(HTTP_AUTH_TYPES)
    expect(secretLabel('http', { authType: 'bearer' })).toBe('Token')
    expect(secretLabel('http', { authType: 'none' })).toBeNull()
    expect(secretLabel('radius')).toBe('Shared secret')
  })
})
