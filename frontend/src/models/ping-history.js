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
  // A grouped column (rttGroup) is drawn up to its highest hourly average.
  const maxima = (points || []).map((p) => p.avgHighMs ?? p.maxMs).filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (!maxima.length) return NICE_SCALES[0]
  const p95 = maxima[Math.min(maxima.length - 1, Math.floor(maxima.length * 0.95))]
  return NICE_SCALES.find((n) => n >= p95) ?? NICE_SCALES[NICE_SCALES.length - 1]
}

// Column widths the lane folds hours into on a wide view, and how many
// columns it aims at (about one per 5 px of a desktop lane).
const GROUP_HOURS = [1, 2, 3, 6, 12, 24]
export const RTT_MAX_COLUMNS = 240

/** The column width for a view `viewMs` wide: whole hours, at most RTT_MAX_COLUMNS columns. */
export function rttBucketMs(viewMs, maxColumns = RTT_MAX_COLUMNS) {
  const hours = viewMs / HOUR_MS / maxColumns
  return (GROUP_HOURS.find((h) => h >= hours) ?? GROUP_HOURS[GROUP_HOURS.length - 1]) * HOUR_MS
}

/**
 * Hours folded into columns `bucketMs` wide (aligned to UTC): checks, replies
 * and offline checks added, min/max kept, the average weighted by replies,
 * and the lowest and highest hourly average (avgLowMs/avgHighMs), which the
 * lane draws as the band so one spike doesn't fill a whole day. Each column
 * carries `spanMs`. One-hour columns are the points unchanged.
 */
export function rttGroup(points, bucketMs) {
  if (!bucketMs || bucketMs <= HOUR_MS) return (points || []).map((p) => ({ ...p, spanMs: HOUR_MS }))
  const groups = new Map()
  for (const p of points || []) {
    const at = Math.floor(Date.parse(p.at) / bucketMs) * bucketMs
    let g = groups.get(at)
    if (!g) {
      g = { at: new Date(at).toISOString(), spanMs: bucketMs, hours: 0, downHours: 0, checks: 0, answered: 0, offline: 0, minMs: null, maxMs: null, avgLowMs: null, avgHighMs: null, weighted: 0, replies: 0 }
      groups.set(at, g)
    }
    g.hours += 1
    if (p.checks && !p.answered) g.downHours += 1
    g.checks += p.checks || 0
    g.answered += p.answered || 0
    g.offline += p.offline || 0
    if (p.minMs != null) g.minMs = g.minMs == null ? p.minMs : Math.min(g.minMs, p.minMs)
    if (p.maxMs != null) g.maxMs = g.maxMs == null ? p.maxMs : Math.max(g.maxMs, p.maxMs)
    if (p.avgMs != null) {
      g.avgLowMs = g.avgLowMs == null ? p.avgMs : Math.min(g.avgLowMs, p.avgMs)
      g.avgHighMs = g.avgHighMs == null ? p.avgMs : Math.max(g.avgHighMs, p.avgMs)
      if (p.answered) {
        g.weighted += p.avgMs * p.answered
        g.replies += p.answered
      }
    }
  }
  return [...groups.values()].sort((a, b) => a.at.localeCompare(b.at)).map(({ weighted, replies, ...g }) => ({
    ...g,
    avgMs: replies ? Math.round(weighted / replies) : null,
    lossPct: g.checks ? Math.round(((g.checks - g.answered) / g.checks) * 1000) / 10 : null,
  }))
}

/**
 * How one hour (or grouped column) is drawn, in % of the lane's height from
 * the bottom: a band from min to max (a grouped column: its lowest to highest
 * hourly average), a tick at the average. state: 'ok' | 'loss' (some checks
 * got no reply) | 'down' (none did; a grouped column: in at least one of its
 * hours, its band still drawn) | 'none' (not checked).
 */
export function rttColumn(point, scale) {
  const pct = (v) => Math.max(0, Math.min(100, (v / scale) * 100))
  if (!point?.checks) return { state: 'none', band: null, avg: null, clipped: false }
  if (!point.answered) return { state: 'down', band: null, avg: null, clipped: false }
  const state = point.downHours ? 'down' : point.lossPct > 0 ? 'loss' : 'ok'
  if (point.avgMs == null) return { state, band: null, avg: null, clipped: false }
  const grouped = point.avgHighMs != null
  const low = grouped ? point.avgLowMs : (point.minMs ?? point.avgMs)
  const high = grouped ? point.avgHighMs : (point.maxMs ?? point.avgMs)
  const bottom = pct(low)
  const top = pct(high)
  return {
    state,
    band: { bottom, height: Math.max(top - bottom, 2) },
    avg: pct(point.avgMs),
    clipped: (high ?? 0) > scale,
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
    if (point.avgHighMs != null && point.hours > 1) lines.push(`Hourly averages ${ms(point.avgLowMs)} to ${ms(point.avgHighMs)} over ${point.hours} hours`)
  }
  if (point.downHours) lines.push(`No reply at all in ${point.downHours} of ${point.hours} hours`)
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
