/**
 * The dashboard's status trend: recorded time per day (GET /reports/status-days)
 * and the counts right now, both as shares of 100%. Pure helpers.
 */
export const TREND_DAYS = 30

/** Drawn from the bottom of the stack up; `color` is a theme color, null the neutral one. */
export const TREND_STATUSES = [
  { key: 'online', label: 'Online', color: 'success' },
  { key: 'unknown', label: 'Unknown', color: null },
  { key: 'maintenance', label: 'Maintenance', color: 'info' },
  { key: 'warning', label: 'Warning', color: 'warning' },
  { key: 'offline', label: 'Offline', color: 'error' }
]

// History has no 'unknown': time without a status isn't recorded.
const RECORDED = ['online', 'maintenance', 'warning', 'offline']

/** 'YYYY-MM-DD' and the days after it, up to `to`. */
function dayRange (from, to) {
  const days = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    days.push(new Date(t).toISOString().slice(0, 10))
  }
  return days
}

/**
 * One point per day from the first recorded day on: each status's share (0-100)
 * of the time that was measured. A day nothing was measured has shares null: a
 * gap in the chart, never 0%.
 */
export function trendPoints (history) {
  const byDay = new Map((history?.days || []).map((d) => [d.day, d]))
  const first = history?.days?.[0]?.day
  if (!first) return []
  return dayRange(first, history.to).map((day) => {
    const d = byDay.get(day)
    const measured = d ? RECORDED.reduce((sum, k) => sum + (d[k] || 0), 0) : 0
    return {
      day,
      estimated: Boolean(d?.estimated),
      shares: measured ? Object.fromEntries(RECORDED.map((k) => [k, ((d[k] || 0) / measured) * 100])) : null
    }
  })
}

/** The current counts as shares, in stack order, statuses nobody has left out. */
export function currentShares (stats) {
  const total = stats?.total || 0
  if (!total) return []
  const counts = { online: stats.online || 0, warning: stats.warning || 0, offline: stats.offline || 0, unknown: stats.unknown || 0 }
  // The summary counts every device but has no figure for maintenance.
  counts.maintenance = Math.max(0, total - counts.online - counts.warning - counts.offline - counts.unknown)
  return TREND_STATUSES.filter((s) => counts[s.key] > 0).map((s) => ({ ...s, count: counts[s.key], percent: (counts[s.key] / total) * 100 }))
}

/** One decimal, but never "0%" for a part that exists nor "100%" beside another. */
export function percentText (percent) {
  if (percent > 0 && percent < 0.1) return '<0.1%'
  if (percent < 100 && percent > 99.9) return '>99.9%'
  return `${percent.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`
}
