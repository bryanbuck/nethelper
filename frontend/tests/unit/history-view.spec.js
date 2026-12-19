// The History tab's zoom/scroll rules (models/history-view.js).
import {
  HOUR_MS, DAY_MS, MIN_SPAN_MS, MAX_SPAN_MS, MAX_BACK_MS, HISTORY_RANGES,
  clampView, zoomView, panView, endsNow, presetFor, covers, fetchWindow, niceTicks,
} from '@/models/history-view'

const now = new Date('2026-12-18T12:00:00Z').getTime()
const last = (ms, end = now) => ({ from: end - ms, to: end })

describe('history view', () => {
  test('presets match the backend ranges', () => {
    expect(HISTORY_RANGES.map((r) => r.value)).toEqual(['4h', '24h', '7d', '30d'])
  })

  test('zooming stops at 4 hours and at 90 days', () => {
    expect(zoomView(last(DAY_MS), 0.01, 1, now)).toEqual(last(MIN_SPAN_MS))
    const out = zoomView(last(30 * DAY_MS), 100, 1, now)
    expect(out.to - out.from).toBe(MAX_SPAN_MS)
    expect(out.to).toBe(now)
  })

  test('zooming keeps the anchored moment in place', () => {
    const v = { from: now - 2 * DAY_MS, to: now - DAY_MS }
    const pivot = v.from + (v.to - v.from) * 0.25
    const z = zoomView(v, 0.5, 0.25, now)
    expect(z.to - z.from).toBe(12 * HOUR_MS)
    expect(z.from + (z.to - z.from) * 0.25).toBe(pivot)
  })

  test('zooming out near now cannot run past now', () => {
    const z = zoomView(last(DAY_MS), 2, 0.5, now)
    expect(z).toEqual(last(2 * DAY_MS))
  })

  test('scrolling keeps the span and stops at now and 90 days back', () => {
    expect(panView(last(DAY_MS), HOUR_MS, now)).toEqual(last(DAY_MS))
    expect(panView(last(DAY_MS), -HOUR_MS, now)).toEqual(last(DAY_MS, now - HOUR_MS))
    const back = panView(last(DAY_MS), -365 * DAY_MS, now)
    expect(back).toEqual({ from: now - MAX_BACK_MS, to: now - MAX_BACK_MS + DAY_MS })
  })

  test('clampView fixes a span outside the limits', () => {
    expect(clampView({ from: now - HOUR_MS, to: now }, now)).toEqual(last(MIN_SPAN_MS))
  })

  test('a view ending now with a preset span is that preset', () => {
    expect(presetFor(last(4 * HOUR_MS, now - 60e3), now)).toBe('4h')
    expect(presetFor(last(7 * DAY_MS), now)).toBe('7d')
    expect(presetFor(last(5 * HOUR_MS), now)).toBeNull()
    expect(presetFor(last(DAY_MS, now - 6 * HOUR_MS), now)).toBeNull()
    expect(endsNow(last(DAY_MS, now - 10 * 60e3), now)).toBe(false)
  })

  test('covers: loaded data reaching (almost) now covers up to now', () => {
    const data = { from: new Date(now - DAY_MS).toISOString(), to: new Date(now - 60e3).toISOString() }
    expect(covers(data, last(4 * HOUR_MS), now)).toBe(true)
    expect(covers(data, last(2 * DAY_MS), now)).toBe(false)
    const old = { from: new Date(now - 3 * DAY_MS).toISOString(), to: new Date(now - 2 * DAY_MS).toISOString() }
    expect(covers(old, last(DAY_MS, now - DAY_MS), now)).toBe(false)
    expect(covers(null, last(DAY_MS), now)).toBe(false)
  })

  test('fetchWindow pads by a view each side, never past now or 90 days, always covering the view', () => {
    const v = last(DAY_MS, now - 3 * DAY_MS)
    expect(fetchWindow(v, now)).toEqual({
      from: new Date(now - 5 * DAY_MS).toISOString(), to: new Date(now - 2 * DAY_MS).toISOString(),
    })
    expect(new Date(fetchWindow(last(DAY_MS), now).to).getTime()).toBe(now)
    const wide = last(60 * DAY_MS, now - 10 * DAY_MS)
    const w = fetchWindow(wide, now)
    const [from, to] = [new Date(w.from).getTime(), new Date(w.to).getTime()]
    expect(to - from).toBeLessThanOrEqual(MAX_SPAN_MS)
    expect(from).toBeLessThanOrEqual(wide.from)
    expect(to).toBeGreaterThanOrEqual(wide.to)
  })

  test('ticks fall on round local times, midnights labelled with the date', () => {
    const from = new Date(2026, 11, 17, 21, 10).getTime()
    const to = new Date(2026, 11, 18, 1, 10).getTime()
    const ticks = niceTicks(from, to, 6)
    expect(ticks.map((t) => t.label)).toEqual(['22:00', '23:00', 'Dec 18', '01:00'])
    for (const t of ticks) expect(new Date(t.t).getMinutes()).toBe(0)
    const days = niceTicks(new Date(2026, 10, 18).getTime(), new Date(2026, 11, 18).getTime(), 6)
    expect(days.length).toBeLessThanOrEqual(7)
    expect(days.every((t) => /^[A-Z][a-z]{2} \d+$/.test(t.label))).toBe(true)
    expect(niceTicks(to, from, 6)).toEqual([])
  })
})
