import { describe, test, expect } from 'vitest'
import { lastSyncInfo, lastTestInfo } from '@/models/cloud-integrations'

const now = Date.parse('2026-12-01T16:00:00Z')

describe('Settings -> Credentials: last sync first, test second', () => {
  test('a successful sync says when and how many devices', () => {
    const info = lastSyncInfo({ at: '2026-12-01T15:55:00Z', status: 'success', devices: 13 }, { now })
    expect(info).toMatchObject({ color: 'success', text: 'Last sync 5 min ago · 13 devices listed', detail: null })
  })

  test('a failed sync gives its error and the last success', () => {
    const info = lastSyncInfo({
      at: '2026-12-01T15:35:00Z', status: 'failed', error: 'Rate limit exceeded', devices: 13, succeededAt: '2026-12-01T13:35:00Z'
    }, { now })
    expect(info.color).toBe('error')
    expect(info.text).toBe('Last sync failed 25 min ago')
    expect(info.detail).toBe('Rate limit exceeded · Last successful sync 2 h ago')
    expect(lastSyncInfo({ at: '2026-12-01T15:35:00Z', status: 'failed', error: null }, { now }).detail).toBe('No successful sync yet')
  })

  test('never synced', () => {
    expect(lastSyncInfo(null).text).toBe('Not synced yet')
    expect(lastSyncInfo(null, { isActive: false }).text).toBe('Not synced (inactive)')
  })

  test('the test result', () => {
    expect(lastTestInfo({ lastTested: null }).text).toBe('Never tested')
    expect(lastTestInfo({ lastTested: '2026-12-01T15:00:00Z', lastTestStatus: 'success' }, now)).toMatchObject({ color: 'success', text: 'Test passed 1 h ago' })
    expect(lastTestInfo({ lastTested: '2026-12-01T15:00:00Z', lastTestStatus: 'failed' }, now)).toMatchObject({ color: 'error', text: 'Test failed 1 h ago' })
  })
})
