// The History tab's viewport: which slice of time the lanes show, and the
// window of data to fetch for it. Pure (times are epoch milliseconds), so the
// zoom/scroll rules are unit-tested apart from the component.
import { addDays, format, startOfDay } from 'date-fns'

export const MINUTE_MS = 60 * 1000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

// The closest zoom, and the widest: the backend serves at most 90 days at once.
export const MIN_SPAN_MS = 4 * HOUR_MS
export const MAX_SPAN_MS = 90 * DAY_MS
// How far back the view may scroll. Events are pruned after
// DEVICE_EVENT_RETENTION_DAYS (30 by default), so older time is mostly no data.
export const MAX_BACK_MS = 90 * DAY_MS
// A view ending this close to now counts as "ending now" (the data's `to` is the
// moment it was loaded, and the page refreshes it every 5 minutes).
export const NOW_SLACK_MS = 5 * MINUTE_MS

// Preset windows, all ending now; the backend's `range` values.
export const HISTORY_RANGES = [
  { value: '4h', label: '4 h', short: '4h', ms: 4 * HOUR_MS },
  { value: '24h', label: '24 h', short: '24h', ms: DAY_MS },
  { value: '7d', label: '7 days', short: '7d', ms: 7 * DAY_MS },
  { value: '30d', label: '30 days', short: '30d', ms: 30 * DAY_MS },
]

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** Keep a view's span within the zoom limits and its edges within [now − MAX_BACK, now]. */
export function clampView ({ from, to }, now) {
  const span = clamp(to - from, MIN_SPAN_MS, MAX_SPAN_MS)
  let end = to
  if (end > now) end = now
  if (end - span < now - MAX_BACK_MS) end = now - MAX_BACK_MS + span
  return { from: end - span, to: end }
}

/**
 * Zoom by `factor` (< 1 in, > 1 out) keeping the moment at `anchor` (0 = left
 * edge, 1 = right edge) where it is.
 */
export function zoomView (view, factor, anchor, now) {
  const span = view.to - view.from
  const next = clamp(span * factor, MIN_SPAN_MS, MAX_SPAN_MS)
  const a = clamp(anchor, 0, 1)
  const pivot = view.from + span * a
  const from = pivot - next * a
  return clampView({ from, to: from + next }, now)
}

/** Move the view by `deltaMs` (negative = earlier), keeping its span. */
export function panView (view, deltaMs, now) {
  return clampView({ from: view.from + deltaMs, to: view.to + deltaMs }, now)
}

/** The view ends now (give or take NOW_SLACK_MS). */
export const endsNow = (view, now) => view.to >= now - NOW_SLACK_MS

/** The preset a view ending now matches exactly in span, if any. */
export function presetFor (view, now) {
  if (!endsNow(view, now)) return null
  const span = view.to - view.from
  return HISTORY_RANGES.find((r) => Math.abs(r.ms - span) < 1000)?.value || null
}

/** The loaded data covers the view (data reaching to within NOW_SLACK_MS of now covers up to now). */
export function covers (data, view, now) {
  if (!data) return false
  const from = new Date(data.from).getTime()
  const to = new Date(data.to).getTime()
  const reach = to >= now - NOW_SLACK_MS ? Math.max(to, now) : to
  return from <= view.from && view.to <= reach
}

/**
 * What to fetch for a view: the view plus one view's width on each side, so
 * a short scroll needs no new request. Never past now, never more than the
 * backend's 90 days, always covering the view itself. ISO strings, ready for
 * the API's `from`/`to`.
 */
export function fetchWindow (view, now) {
  const span = view.to - view.from
  const to = Math.min(now, view.to + span, view.from + MAX_SPAN_MS)
  const from = Math.max(view.from - span, to - MAX_SPAN_MS)
  return { from: new Date(from).toISOString(), to: new Date(Math.max(to, view.to)).toISOString() }
}

const TICK_STEPS = [
  15 * MINUTE_MS, 30 * MINUTE_MS, HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS,
  DAY_MS, 2 * DAY_MS, 7 * DAY_MS, 14 * DAY_MS, 30 * DAY_MS,
]

/**
 * Axis ticks on round local times (whole hours, midnights) between `from`
 * and `to`, at most about `maxCount` of them. A midnight is labelled with its
 * date, other ticks with the time.
 * @returns {Array<{t: number, label: string}>}
 */
export function niceTicks (from, to, maxCount) {
  const span = to - from
  if (!(span > 0) || maxCount < 1) return []
  const step = TICK_STEPS.find((s) => span / s <= maxCount) || TICK_STEPS[TICK_STEPS.length - 1]
  const ticks = []
  if (step < DAY_MS) {
    const base = startOfDay(new Date(from)).getTime()
    for (let t = base + Math.ceil((from - base) / step) * step; t <= to; t += step) {
      const d = new Date(t)
      const midnight = d.getHours() === 0 && d.getMinutes() === 0
      ticks.push({ t, label: format(d, midnight ? 'MMM d' : 'HH:mm') })
    }
  } else {
    const days = Math.round(step / DAY_MS)
    for (let d = startOfDay(new Date(from)); d.getTime() <= to; d = addDays(d, days)) {
      if (d.getTime() >= from) ticks.push({ t: d.getTime(), label: format(d, 'MMM d') })
    }
  }
  return ticks
}
