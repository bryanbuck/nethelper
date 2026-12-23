import { describe, it, expect } from 'vitest'
import { currentShares, percentText, trendPoints } from '@/models/status-trend'

const day = (d, values) => ({ day: d, estimated: false, online: 0, warning: 0, offline: 0, maintenance: 0, ...values })

describe('trendPoints', () => {
  it('gives shares of measured time that add up to 100', () => {
    const [p] = trendPoints({ to: '2026-12-01', days: [day('2026-12-01', { online: 900, warning: 50, offline: 50 })] })
    expect(p.shares).toEqual({ online: 90, warning: 5, offline: 5, maintenance: 0 })
  })

  it('leaves a gap, not 0%, for a day without a record, up to the last day', () => {
    const points = trendPoints({ to: '2026-12-04', days: [day('2026-11-30', { online: 1 }), day('2026-12-01'), day('2026-12-03', { offline: 1 })] })
    expect(points.map((p) => p.day)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'])
    expect(points.map((p) => p.shares?.offline ?? null)).toEqual([0, null, null, 100, null])
  })

  it('is empty with no history', () => {
    expect(trendPoints(null)).toEqual([])
    expect(trendPoints({ to: '2026-12-01', days: [] })).toEqual([])
  })
})

describe('currentShares', () => {
  it('lists the statuses in use; what the counts leave over is maintenance', () => {
    const shares = currentShares({ total: 10, online: 6, offline: 2, warning: 0, unknown: 1 })
    expect(shares.map((s) => [s.key, s.count, s.percent])).toEqual([['online', 6, 60], ['unknown', 1, 10], ['maintenance', 1, 10], ['offline', 2, 20]])
  })

  it('is empty without devices', () => expect(currentShares({ total: 0 })).toEqual([]))
})

it('never rounds a part away, nor up to the whole', () => {
  expect([0, 0.01, 95.44, 99.95, 100].map(percentText)).toEqual(['0%', '<0.1%', '95.4%', '>99.9%', '100%'])
})
