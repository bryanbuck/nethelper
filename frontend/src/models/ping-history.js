/**
 * The hourly ping history (backend services/ping-rollup.service.js) as the
 * device page shows it: the History tab's response-time lane and the
 * monthly availability card. Pure helpers, unit-tested.
 *
 * A point: { at, checks, answered, offline, lossPct, minMs, avgMs, maxMs }
 * for one hour. A month: { month: 'YYYY-MM', uptimePct, checks, answered,
 * offline, lossPct, avgMs, minMs, maxMs, hours, from, to }.
 */

export const HOUR_MS = 3600 * 1000

// Ceilings the lane's scale snaps to, in ms.
const NICE_SCALES = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000]

/**
 * The lane's top, in ms: the 95th percentile of the hours' maxima, rounded up
 * to a round number, so one spike doesn't flatten every other hour (taller
 * hours are cut off at the top and say so).
 */
export function rttScale(points) {
  const maxima = (points || []).map((p) => p.maxMs).filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (!maxima.length) return NICE_SCALES[0]
  const p95 = maxima[Math.min(maxima.length - 1, Math.floor(maxima.length * 0.95))]
  return NICE_SCALES.find((n) => n >= p95) ?? NICE_SCALES[NICE_SCALES.length - 1]
}

/**
 * How one hour is drawn, in % of the lane's height from the bottom: a band
 * from min to max, a tick at the average. state: 'ok' | 'loss' (some checks
 * got no reply) | 'down' (none did) | 'none' (not checked).
 */
export function rttColumn(point, scale) {
  const pct = (v) => Math.max(0, Math.min(100, (v / scale) * 100))
  if (!point?.checks) return { state: 'none', band: null, avg: null, clipped: false }
  if (!point.answered) return { state: 'down', band: null, avg: null, clipped: false }
  const state = point.lossPct > 0 ? 'loss' : 'ok'
  if (point.avgMs == null) return { state, band: null, avg: null, clipped: false }
  const bottom = pct(point.minMs ?? point.avgMs)
  const top = pct(point.maxMs ?? point.avgMs)
  return {
    state,
    band: { bottom, height: Math.max(top - bottom, 2) },
    avg: pct(point.avgMs),
    clipped: (point.maxMs ?? 0) > scale,
  }
}

// The ping monitor rounds to whole milliseconds: a LAN reply under 1 ms reads 0.
export const msText = (v) => (v == null ? '—' : v < 1 ? '<1 ms' : `${v} ms`)
const ms = msText

/** Tooltip lines for one hour, after the caller's time line. */
export function rttLines(point) {
  if (!point?.checks) return ['Not pinged in this hour']
  const lines = []
  if (point.answered) {
    lines.push(point.avgMs == null
      ? 'Replies carried no response time'
      : `Average ${ms(point.avgMs)} (min ${ms(point.minMs)}, max ${ms(point.maxMs)})`)
  }
  const missed = point.checks - point.answered
  lines.push(missed
    ? `No reply to ${missed} of ${point.checks} check${point.checks === 1 ? '' : 's'} (${point.lossPct}%)`
    : `Answered all ${point.checks} check${point.checks === 1 ? '' : 's'}`)
  if (point.offline) lines.push(`Offline for ${point.offline} of them`)
  return lines
}

/**
 * Average response and loss over several hours: the average weighted by
 * replies, loss by checks. Nulls when nothing was measured.
 */
export function rttTotals(points) {
  let checks = 0
  let answered = 0
  let weighted = 0
  let replies = 0
  for (const p of points || []) {
    checks += p.checks || 0
    answered += p.answered || 0
    if (p.avgMs != null && p.answered) {
      weighted += p.avgMs * p.answered
      replies += p.answered
    }
  }
  return {
    checks,
    avgMs: replies ? Math.round(weighted / replies) : null,
    lossPct: checks ? Math.round(((checks - answered) / checks) * 1000) / 10 : null,
  }
}

/**
 * Availability text and color for a month. 100% is shown only when no check
 * left the device offline (99.96 would round up to it).
 */
export function monthUptimeInfo(m) {
  if (!m || m.uptimePct == null) return { text: 'No data', color: 'medium-emphasis' }
  const text = m.uptimePct === 100 && m.offline > 0 ? '99.9%' : `${m.uptimePct}%`
  const color = m.uptimePct >= 99 ? 'success' : m.uptimePct >= 95 ? 'warning' : 'error'
  return { text, color }
}

const monthKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

/**
 * Rows for the monthly card, newest first, in the browser's time zone (the
 * one the months were grouped in). `partialFrom` is set when the data starts
 * after the month's first day (a new device, or the retention's edge).
 */
export function monthRows(months, now = new Date()) {
  return (months || []).map((m) => {
    const [y, mo] = m.month.split('-').map(Number)
    const start = new Date(y, mo - 1, 1)
    const from = new Date(m.from)
    const current = m.month === monthKeyOf(now)
    return {
      key: m.month,
      label: start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
      current,
      partialFrom: from - start > 24 * HOUR_MS ? from : null,
      uptime: monthUptimeInfo(m),
      avgText: ms(m.avgMs),
      lossText: m.lossPct == null ? '—' : `${m.lossPct}%`,
      checks: m.checks,
    }
  })
}

/** The browser's IANA time zone, for grouping months (UTC when unknown). */
export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}
