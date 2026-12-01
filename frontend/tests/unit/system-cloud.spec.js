import { createRequire } from 'module'
import {
  CLOUD_HEALTH, cloudHealth, quotaInfo, quotaSharedNote, cloudCallsText, cloudContextsText
} from '@/models/system'

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/services/cloud-providers/integration-health.js')

describe('cloud integrations card', () => {
  const now = Date.parse('2026-12-01T05:15:00Z')

  test('labels every health state the backend reports', () => {
    expect(Object.keys(CLOUD_HEALTH).sort()).toEqual([...backend.HEALTH_STATES].sort())
    expect(cloudHealth('nope').label).toBe('nope')
  })

  test('quota: what is left, when it resets, and how close to empty', () => {
    expect(quotaInfo({ limit: 1700, remaining: 0, resetAt: '2026-12-01T05:34:00Z' }, now))
      .toEqual({ text: '0 of 1,700 left · resets in 19 min', share: 1, tone: 'error' })
    expect(quotaInfo({ limit: 1700, remaining: 1600, resetAt: '2026-12-01T05:34:00Z' }, now).tone).toBeNull()
    // A reading from before the reset no longer applies.
    expect(quotaInfo({ limit: 1700, remaining: 0, resetAt: '2026-12-01T05:00:00Z' }, now).share).toBeNull()
    expect(quotaInfo(null)).toBeNull()
  })

  test('says when the cloud counts more than NetHelper sent', () => {
    const api = (calls, remaining) => ({
      hour: { calls },
      quota: { limit: 1700, remaining, resetAt: '2026-12-01T05:34:00Z' }
    })
    expect(quotaSharedNote(api(40, 0), now)).toMatch(/1,700 of the quota is used, but NetHelper sent only 40 calls/)
    expect(quotaSharedNote(api(900, 900), now)).toBeNull()
    expect(quotaSharedNote({ hour: { calls: 3 }, quota: null }, now)).toBeNull()
  })

  test('summarizes the last hour of calls', () => {
    expect(cloudCallsText({ calls: 0 })).toBe('No calls in the last hour')
    expect(cloudCallsText({ calls: 13, ok: 10, rateLimited: 2, errors: 1, avgMs: 340 }))
      .toBe('13 calls · 3 failed (2 rate-limited) · avg 340 ms')
    expect(cloudContextsText([{ context: 'device_list', calls: 12, errors: 0 }, { context: 'alarms', calls: 8, errors: 2 }]))
      .toBe('device list 12 · alarms 8 (2 failed)')
  })
})
