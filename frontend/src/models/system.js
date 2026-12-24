/**
 * Display helpers for the System Status page (views/system/). Pure functions,
 * unit tested in tests/unit/system-store.spec.js.
 */

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '—'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${BYTE_UNITS[unit]}`
}

export function formatDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m`
  return `${Math.round(seconds)}s`
}

export function formatNumber(value) {
  return value == null || !Number.isFinite(value) ? '—' : value.toLocaleString()
}

export function formatPercent(value, digits = 0) {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`
}

export function formatMs(value) {
  if (value == null || !Number.isFinite(value)) return '—'
  return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(1)} ms`
}

/** Requests in one sample interval as a per-minute rate. */
export function perMinute(count, intervalMs) {
  if (count == null || !intervalMs) return null
  return (count * 60000) / intervalMs
}

/**
 * The highest `point[key]` in a series and when it was sampled, or null when
 * no point has a value. A null sample is a failed read, not a zero, so it is
 * skipped.
 */
export function peakOf(points, key) {
  let peak = null
  for (const point of points || []) {
    const value = point?.[key]
    if (value == null || !Number.isFinite(value)) continue
    if (!peak || value > peak.value) peak = { value, at: point.at }
  }
  return peak
}

/** used / total as a percentage, or null when either is unknown. */
export function share(used, total) {
  return used == null || !total ? null : (used / total) * 100
}

export const QUEUE_LABELS = {
  automation: 'Automations',
  'automation-ai': 'Automations with AI steps',
  'device-sync': 'Cloud sync',
  notification: 'Notifications',
  cleanup: 'Cleanup',
  'ping-monitor': 'Ping monitor',
  discovery: 'Discovery',
  'config-backup': 'Config backups',
  topology: 'Network Map',
}

export const queueLabel = (name) => QUEUE_LABELS[name] || name

export const STREAM_STATE_COLORS = {
  connected: 'success',
  connecting: 'info',
  disconnected: 'error',
  idle: 'grey',
  stopped: 'grey',
}

/**
 * The ping monitor card. The sweep's rule levels come from the backend
 * (services/ping-sweep-plan.js): anything but `normal` means the sweep
 * loosened its rules to finish inside its interval.
 */
export const PING_MODES = {
  normal: { label: 'Normal rules', color: 'success' },
  reduced: { label: 'Fewer retries', color: 'warning' },
  fast: { label: 'Fast: one ping, short timeout', color: 'warning' },
  'fast+': { label: 'Fast, more at once', color: 'warning' },
}
export const pingMode = (mode) => PING_MODES[mode] || { label: mode || '—', color: 'grey' }

/** Milliseconds as seconds: "4.2 s", "48 s". */
export function formatSeconds(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—'
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
}

/** A share of the interval (0.42) as "42%", and its color. */
export const formatShare = (value) => (value == null || !Number.isFinite(value) ? '—' : `${Math.round(value * 100)}%`)
export function shareColor(value) {
  if (value == null) return 'grey'
  if (value >= 1) return 'error'
  return value >= 0.7 ? 'warning' : 'success'
}

/** How large an outage the sweep keeps up with, in a sentence. */
export function pingHeadroomText(headroom, total) {
  if (!headroom) return ''
  const normal = `Up to ${formatNumber(headroom.outageNormal)} devices can go silent at once at the normal rules`
  if (headroom.outageFast == null) return `${normal}; more than that and sweeps run past the interval.`
  const covered = total != null && total <= headroom.outageFast ? ' (more than this fleet has)' : ''
  return `${normal}; the fast rules keep up to ${formatNumber(headroom.outageFast)}${covered}.`
}

/** Where the device count is heading. An estimate, and worded as one. */
export function pingTrendText(trend) {
  if (!trend) return ''
  if (!trend.added) return `No pinged devices added in the last ${trend.days} days.`
  const watched = trend.addedWatched ? ` (${formatNumber(trend.addedWatched)} watched)` : ''
  const added = `${formatNumber(trend.added)} added in the last ${trend.days} days${watched}`
  if (trend.weeksToLimit === 0) return `${added}. Offline devices alone already use most of the interval.`
  if (trend.weeksToLimit == null) return `${added}. At this rate, no limit in sight.`
  const when = trend.weeksToLimit > 104 ? `${Math.round(trend.weeksToLimit / 52)} years` : `${trend.weeksToLimit} weeks`
  return `${added}. If the same share stays offline, offline devices fill most of the interval in about ${when}.`
}

/** A span of time in the unit that reads best: "42 s", "5 min", "6 h". */
export function formatSpan(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 90 * 1000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
  if (ms < 90 * 60 * 1000) return `${Math.round(ms / 60000)} min`
  return `${(ms / 3600000).toFixed(ms < 36000000 ? 1 : 0)} h`
}

/**
 * The Database card's slow-query line (database.queries): how many queries
 * took longer than the threshold. A warning only when it is happening now.
 */
export function slowQueryNote(queries) {
  if (!queries) return { text: '', tone: null }
  const limit = formatSpan(queries.thresholdMs)
  if (!queries.slowLastDay) return { text: `None over ${limit} in the last day`, tone: null }
  const day = `${formatNumber(queries.slowLastDay)} in the last day`
  if (!queries.slowLastHour) return { text: `None over ${limit} in the last hour, ${day}`, tone: null }
  return {
    text: `${formatNumber(queries.slowLastHour)} over ${limit} in the last hour, ${day}`,
    tone: queries.slowLastHour >= 10 ? 'warning' : null,
  }
}

/**
 * One line on how a scheduled job (subsystems.jobs) has been doing: what
 * stands out first, else that nothing does. `tone` colors it.
 */
export function jobNote(job) {
  if (!job) return { text: '', tone: null }
  if (job.last && job.last.ok === false) {
    return { text: `Last run failed${job.last.error ? `: ${job.last.error}` : ''}`, tone: 'error' }
  }
  const parts = []
  if (job.overruns) parts.push(`${job.overruns} of ${job.runs} run(s) over the interval`)
  if (job.skipped) parts.push(`${job.skipped} skipped (the run before was still going)`)
  if (job.abandoned) parts.push(`${job.abandoned} never finished (the next run went ahead)`)
  if (job.failed) parts.push(`${job.failed} failed`)
  if (parts.length) return { text: `${parts.join(' · ')}, last 24 h`, tone: 'warning' }
  if (!job.last) return { text: 'No run has finished since the server started', tone: null }
  return { text: `${job.runs} run(s) in the last 24 h, all in time`, tone: null }
}

/**
 * Cloud integrations card: health verdicts from the backend's
 * services/cloud-providers/integration-health.js (state list parity-tested).
 */
export const CLOUD_HEALTH = {
  failing: { label: 'Failing', color: 'error', icon: 'mdi-alert-circle' },
  'rate-limited': { label: 'Rate limited', color: 'error', icon: 'mdi-speedometer' },
  degraded: { label: 'Degraded', color: 'warning', icon: 'mdi-alert' },
  idle: { label: 'No calls yet', color: 'grey', icon: 'mdi-pause-circle-outline' },
  ok: { label: 'Healthy', color: 'success', icon: 'mdi-check-circle' },
  inactive: { label: 'Inactive', color: 'grey', icon: 'mdi-power-plug-off' }
}

export function cloudHealth(state) {
  return CLOUD_HEALTH[state] || { label: state || 'Unknown', color: 'grey', icon: 'mdi-help-circle' }
}

/** Minutes (or hours) until an ISO time, for "resets in …". */
function untilText(iso, now) {
  const ms = Date.parse(iso) - now
  if (!Number.isFinite(ms)) return null
  if (ms <= 0) return 'now'
  const minutes = Math.ceil(ms / 60000)
  return minutes < 60 ? `in ${minutes} min` : `in ${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/**
 * The cloud's own request quota, as its last reply reported it:
 * { text, share (used, 0..1) | null, tone }. Null when the cloud sends none
 * (Mist) or no call has been made.
 */
export function quotaInfo(quota, now = Date.now()) {
  if (!quota || (quota.limit == null && quota.remaining == null)) return null
  const reset = quota.resetAt ? untilText(quota.resetAt, now) : null
  // A reading from before the reset says nothing about the quota now.
  if (quota.resetAt && reset === 'now') {
    return { text: `${formatNumber(quota.limit)} per window; reset since the last call`, share: null, tone: null }
  }
  const parts = []
  if (quota.limit != null && quota.remaining != null) {
    parts.push(`${formatNumber(quota.remaining)} of ${formatNumber(quota.limit)} left`)
  } else if (quota.remaining != null) {
    parts.push(`${formatNumber(quota.remaining)} left`)
  }
  if (reset) parts.push(`resets ${reset}`)
  const share = quota.limit > 0 && quota.remaining != null ? Math.min(1, Math.max(0, 1 - quota.remaining / quota.limit)) : null
  return {
    text: parts.join(' · '),
    share,
    tone: share == null ? null : share >= 0.9 ? 'error' : share >= 0.75 ? 'warning' : null
  }
}

/**
 * When the cloud reports far more of its quota used than NetHelper sent in
 * the last hour, say so: the cloud is counting something NetHelper didn't
 * send (seen on Aruba Central, 2026-12-01). Returns a sentence, or null.
 */
export function quotaSharedNote(api, now = Date.now()) {
  const quota = api?.quota
  if (!quota || !(quota.limit > 0) || quota.remaining == null) return null
  if (quota.resetAt && Date.parse(quota.resetAt) <= now) return null
  const used = quota.limit - quota.remaining
  const ours = api.hour?.calls || 0
  if (used < 50 || used < ours * 2) return null
  return `${formatNumber(used)} of the quota is used, but NetHelper sent only ${formatNumber(ours)} calls in the last hour: ` +
    'the cloud is counting requests NetHelper did not send.'
}

/** "12 calls · 2 failed · avg 340 ms" for the last hour. */
export function cloudCallsText(hour) {
  if (!hour || !hour.calls) return 'No calls in the last hour'
  const parts = [`${formatNumber(hour.calls)} call${hour.calls === 1 ? '' : 's'}`]
  const failed = (hour.errors || 0) + (hour.rateLimited || 0)
  if (failed) parts.push(`${formatNumber(failed)} failed${hour.rateLimited ? ` (${formatNumber(hour.rateLimited)} rate-limited)` : ''}`)
  if (hour.avgMs != null) parts.push(`avg ${formatMs(hour.avgMs)}`)
  return parts.join(' · ')
}

/** The busiest kinds of call in the last hour: "device_list 12 · alarms 8 (2 failed)". */
export function cloudContextsText(contexts, limit = 6) {
  const list = (contexts || []).slice(0, limit)
  if (!list.length) return ''
  const rest = (contexts || []).length - list.length
  return list
    .map((c) => `${c.context.replace(/_/g, ' ')} ${formatNumber(c.calls)}${c.errors ? ` (${formatNumber(c.errors)} failed)` : ''}`)
    .join(' · ') + (rest > 0 ? ` · ${rest} more` : '')
}

// ---- Trends from the hourly rollups (GET /system/history) ----

export const TREND_RANGES = [
  { value: '24h', label: '24 h', spanMs: 24 * 3600e3, bucketMs: 3600e3 },
  { value: '7d', label: '7 days', spanMs: 7 * 24 * 3600e3, bucketMs: 6 * 3600e3 },
  { value: '30d', label: '30 days', spanMs: 30 * 24 * 3600e3, bucketMs: 24 * 3600e3 },
  { value: '90d', label: '90 days', spanMs: 90 * 24 * 3600e3, bucketMs: 24 * 3600e3 }
]

// The key the server files the env-var Central fallback under (no integration id).
export const ENV_CLOUD_KEY = 'env'
export const cloudTrendKey = (integrationId) => integrationId ?? ENV_CLOUD_KEY

/**
 * Hourly points folded into the range's buckets (hours for 24 h, 6 hours for
 * 7 days, days beyond), every bucket present from `from` to `to`, empty ones
 * with `empty: true`. Buckets are aligned to UTC. Pure.
 */
export function trendBuckets(points, { range, from, to }) {
  const def = TREND_RANGES.find((r) => r.value === range) || TREND_RANGES[0]
  const size = def.bucketMs
  const start = Math.floor(Date.parse(from) / size) * size
  const end = Date.parse(to)
  const buckets = []
  for (let at = start; at <= end; at += size) {
    buckets.push({ at: new Date(at).toISOString(), count: 0, ok: 0, failed: 0, limited: 0, overruns: 0, minMs: null, maxMs: null, msSum: 0, msCount: 0, empty: true })
  }
  for (const p of points || []) {
    const i = Math.floor((Date.parse(p.at) - start) / size)
    const b = buckets[i]
    if (!b) continue
    b.empty = false
    b.count += p.count || 0
    b.ok += p.ok || 0
    b.failed += p.failed || 0
    b.limited += p.limited || 0
    b.overruns += p.overruns || 0
    if (p.minMs != null) b.minMs = b.minMs == null ? p.minMs : Math.min(b.minMs, p.minMs)
    if (p.maxMs != null) b.maxMs = b.maxMs == null ? p.maxMs : Math.max(b.maxMs, p.maxMs)
    // avgMs is per timed call or run; weigh it by the hour's count.
    if (p.avgMs != null) {
      const n = p.count || 1
      b.msSum += p.avgMs * n
      b.msCount += n
    }
  }
  return buckets.map(({ msSum, msCount, ...b }) => ({ ...b, avgMs: msCount ? Math.round(msSum / msCount) : null }))
}

/** Totals over the points shown (calls or runs). Pure. */
export function trendTotals(points) {
  const t = { count: 0, ok: 0, failed: 0, limited: 0, overruns: 0, maxMs: null, avgMs: null }
  let sum = 0
  let n = 0
  for (const p of points || []) {
    t.count += p.count || 0
    t.ok += p.ok || 0
    t.failed += p.failed || 0
    t.limited += p.limited || 0
    t.overruns += p.overruns || 0
    if (p.maxMs != null) t.maxMs = t.maxMs == null ? p.maxMs : Math.max(t.maxMs, p.maxMs)
    if (p.avgMs != null) {
      sum += p.avgMs * (p.count || 1)
      n += p.count || 1
    }
  }
  if (n) t.avgMs = Math.round(sum / n)
  return t
}

/** One line under a cloud integration's trend. Pure. */
export function cloudTrendText(totals) {
  if (!totals.count) return 'No calls in this period.'
  const parts = [`${formatNumber(totals.count)} calls`]
  const failed = totals.failed + totals.limited
  parts.push(failed ? `${formatNumber(failed)} failed (${formatShare(failed / totals.count)})` : 'none failed')
  if (totals.limited) parts.push(`${formatNumber(totals.limited)} rate-limited`)
  if (totals.avgMs != null) parts.push(`${formatMs(totals.avgMs)} average`)
  return parts.join(' · ')
}

/** One line under a job's trend. Pure. */
export function jobTrendText(totals, intervalMs) {
  if (!totals.count && !totals.limited) return 'No runs in this period.'
  const parts = [`${formatNumber(totals.count)} runs`]
  if (totals.failed) parts.push(`${formatNumber(totals.failed)} failed`)
  if (totals.overruns) parts.push(`${formatNumber(totals.overruns)} over the interval`)
  if (totals.limited) parts.push(`${formatNumber(totals.limited)} skipped`)
  if (totals.avgMs != null) parts.push(`${formatSpan(totals.avgMs)} average`)
  if (totals.maxMs != null) parts.push(`longest ${formatSpan(totals.maxMs)}`)
  if (intervalMs) parts.push(`every ${formatSpan(intervalMs)}`)
  return parts.join(' · ')
}
