import { describe, it, expect } from 'vitest'
import { fitCount } from '@/utils/fit-count'

describe('fitCount', () => {
  it('shows everything when it all fits, with no room kept for "+N"', () => {
    // 40 + 4 + 40 + 4 + 40 = 128
    expect(fitCount([40, 40, 40], 20, 4, 128)).toBe(3)
  })

  it('keeps room for "+N" when something is left out', () => {
    // two items + gap + marker = 40 + 4 + 40 + 4 + 20 = 108
    expect(fitCount([40, 40, 40], 20, 4, 110)).toBe(2)
    expect(fitCount([40, 40, 40], 20, 4, 107)).toBe(1)
  })

  it('always shows at least one item', () => {
    expect(fitCount([300, 40], 20, 4, 100)).toBe(1)
    expect(fitCount([40], 20, 4, 0)).toBe(1)
  })

  it('shows nothing for an empty list', () => {
    expect(fitCount([], 20, 4, 100)).toBe(0)
  })

  it('tolerates sub-pixel rounding', () => {
    expect(fitCount([50.3, 50.3], 20, 4, 104.4)).toBe(2)
  })
})
