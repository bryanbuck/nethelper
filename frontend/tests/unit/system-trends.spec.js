import { describe, it, expect } from 'vitest'
import {
  trendBuckets, trendTotals, cloudTrendText, jobTrendText, cloudTrendKey, TREND_RANGES
} from '@/models/system'

const T0 = Date.parse('2026-12-21T00:00:00Z')
const H = 3600e3
const iso = (ms) => new Date(ms).toISOString()

describe('trendBuckets', () => {
  it('lays out every hour of a 24 h window, empty ones marked', () => {
    const buckets = trendBuckets([{ at: iso(T0 + 2 * H), count: 3, ok: 2, failed: 1, limited: 0, overruns: 0, minMs: 5, avgMs: 10, maxMs: 20 }],
      { range: '24h', from: iso(T0), to: iso(T0 + 23 * H + 30 * 60e3) })
    expect(buckets).toHaveLength(24)
    expect(buckets[0]).toMatchObject({ empty: true, count: 0, avgMs: null })
    expect(buckets[2]).toMatchObject({ empty: false, count: 3, ok: 2, failed: 1, minMs: 5, maxMs: 20, avgMs: 10 })
  })

  it('folds hours into days for 30 days, weighing averages by count', () => {
    const points = [
      { at: iso(T0 + H), count: 1, ok: 1, failed: 0, limited: 0, overruns: 0, minMs: 10, avgMs: 10, maxMs: 10 },
      { at: iso(T0 + 5 * H), count: 3, ok: 2, failed: 0, limited: 1, overruns: 1, minMs: 20, avgMs: 30, maxMs: 50 }
    ]
    const buckets = trendBuckets(points, { range: '30d', from: iso(T0 - 29 * 24 * H), to: iso(T0 + 6 * H) })
    expect(buckets).toHaveLength(30)
    expect(buckets[29]).toMatchObject({ count: 4, ok: 3, limited: 1, overruns: 1, minMs: 10, maxMs: 50, avgMs: 25 })
  })

  it('uses 6-hour bars for 7 days', () => {
    expect(TREND_RANGES.find((r) => r.value === '7d').bucketMs).toBe(6 * H)
    const buckets = trendBuckets([], { range: '7d', from: iso(T0 - 7 * 24 * H), to: iso(T0) })
    expect(buckets).toHaveLength(29)
  })
})

describe('totals and text', () => {
  it('sums the points and describes a cloud integration', () => {
    const totals = trendTotals([
      { count: 10, ok: 8, failed: 1, limited: 1, overruns: 0, avgMs: 100, maxMs: 300 },
      { count: 10, ok: 10, failed: 0, limited: 0, overruns: 0, avgMs: 200, maxMs: 250 }
    ])
    expect(totals).toMatchObject({ count: 20, ok: 18, failed: 1, limited: 1, avgMs: 150, maxMs: 300 })
    expect(cloudTrendText(totals)).toBe('20 calls · 2 failed (10%) · 1 rate-limited · 150 ms average')
    expect(cloudTrendText(trendTotals([]))).toBe('No calls in this period.')
  })

  it('describes a job against its interval', () => {
    const totals = trendTotals([{ count: 6, ok: 5, failed: 1, limited: 2, overruns: 1, avgMs: 30000, maxMs: 70000 }])
    expect(jobTrendText(totals, 60000)).toBe('6 runs · 1 failed · 1 over the interval · 2 skipped · 30 s average · longest 70 s · every 60 s')
    expect(jobTrendText(trendTotals([]), 60000)).toBe('No runs in this period.')
  })

  it('files the env-var Central fallback under "env"', () => {
    expect(cloudTrendKey(null)).toBe('env')
    expect(cloudTrendKey('abc')).toBe('abc')
  })
})
