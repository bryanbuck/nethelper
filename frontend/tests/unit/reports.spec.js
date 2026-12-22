import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import reportsService from '@/services/reports.service'
import deviceService from '@/services/device.service'
import ReportView from '@/views/reports/ReportView.vue'
import ReportCards from '@/components/dashboard/ReportCards.vue'
import {
  formatDuration, formatPercent, formatValue, shareParts, shareText, tableCsv, dayColumns, niceCeil, sortValue
} from '@/models/reports'

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const shares = (over = {}) => ({ online: 0, warning: 0, offline: 0, maintenance: 0, notMeasured: 0, ...over })

describe('reading a figure', () => {
  test('durations use the two largest units', () => {
    expect([0, 20, 720, 3600, 5400, 273600, 86400 * 400].map(formatDuration)).toEqual(['0', '<1 min', '12 min', '1 h', '1 h 30 min', '3 d 4 h', '400 d'])
  })
  test('nothing measured is a dash, never 0%', () => {
    expect(formatPercent(null)).toBe('—')
    expect(formatPercent(0)).toBe('0%')
    expect(formatValue({ id: null, name: 'sw1' }, 'device')).toBe('sw1')
  })
  test('a small part is never rounded away, nor its neighbor up to 100%', () => {
    const [online, offline] = shareParts(shares({ online: 99999, offline: 1 }))
    expect(offline.key).toBe('offline')
    expect(shareText(offline.percent)).toBe('<0.01%')
    expect(shareText(online.percent)).toBe('>99.99%')
    expect(shareParts(shares())).toEqual([])
  })
  test('unmeasured rows sort below 0', () => {
    expect(sortValue(null, 'percent')).toBeLessThan(sortValue(0, 'percent'))
  })
})

test('CSV has plain numbers, hours, and each status once', () => {
  const { headers, rows } = tableCsv({
    columns: [{ key: 'device', label: 'Device', kind: 'device' }, { key: 'availability', label: 'Availability', kind: 'percent' }, { key: 'shares', label: 'Time', kind: 'shares' }, { key: 'offline', label: 'Offline', kind: 'duration' }],
    rows: [{ device: { id: 'd', name: 'sw1' }, availability: 99.5, shares: shares({ online: 7200, offline: 1800 }), offline: 1800 }]
  })
  expect(headers).toEqual(['Device', 'Availability (%)', 'Online (hours)', 'Warning (hours)', 'Maintenance (hours)', 'Not measured (hours)', 'Offline (hours)'])
  expect(rows).toEqual([['sw1', 99.5, 2, 0, 0, 0, 0.5]])
})

describe('chart columns', () => {
  const days = (n) => Array.from({ length: n }, (_, i) => ({
    day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), availability: 90, shares: shares({ online: 9 * 3600, offline: 3600 })
  }))
  test('a day each up to three months, whole weeks beyond, losing nothing', () => {
    expect(dayColumns(days(90))).toHaveLength(90)
    const weeks = dayColumns(days(365))
    expect(weeks).toHaveLength(53)
    expect(weeks.at(-1)).toMatchObject({ offlineHours: 7, availability: 90 })
    expect(weeks.reduce((sum, w) => sum + w.offlineHours, 0)).toBe(365)
  })
  test('the axis ends on a round number', () => {
    expect([0, 0.3, 1, 7, 23, 480].map(niceCeil)).toEqual([1, 0.3, 1, 8, 30, 500])
  })
})

describe('pages', () => {
  const vuetify = () => createVuetify({ components, directives })
  const report = (over = {}) => ({
    id: 'availability', title: 'Availability', generatedAt: '2026-12-22T12:00:00Z', period: { key: '30d', label: 'Last 30 days', from: '2026-11-23', to: '2026-12-22', timeZone: 'UTC' },
    headline: [{ key: 'availability', label: 'Availability', value: 99.98, kind: 'percent', tone: 'success' }, { key: 'alerts', label: 'Alerts opened', value: 3, kind: 'number' }],
    series: [{ key: 'days', title: 'Time not online', points: [{ day: '2026-12-22', availability: 99, shares: shares({ online: 9900, offline: 100 }) }] }],
    tables: [{ key: 'devices', title: 'By device', columns: [{ key: 'device', label: 'Device', kind: 'device' }], rows: [{ device: { id: 'd1', name: 'sw1' } }, { device: { id: null, name: 'old-sw' } }] }],
    notes: ['Availability is time online divided by…'], ...over
  })
  let router
  const open = async (path) => {
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/reports/:id', component: ReportView }, { path: '/:rest(.*)', component: { template: '<i />' } }] })
    await router.push(path)
    const wrapper = mount(ReportView, { global: { plugins: [vuetify(), router] } })
    await flushPromises()
    return wrapper
  }
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(deviceService, 'getLocations').mockResolvedValue(['HQ'])
    vi.spyOn(deviceService, 'getDeviceGroups').mockResolvedValue([])
  })
  afterEach(() => vi.restoreAllMocks())

  test('filters come from the URL; a removed device is named but not linked', async () => {
    const run = vi.spyOn(reportsService, 'run').mockResolvedValue(report())
    const wrapper = await open('/reports/availability?period=7d&site=HQ')
    expect(run).toHaveBeenCalledWith('availability', { period: '7d', site: 'HQ', group: null, vendor: null, class: 'network' })
    expect(wrapper.text()).toContain('99.98%')
    expect(wrapper.text()).toContain('old-sw (removed)')
    expect(wrapper.findAll('a[href^="/devices/"]')).toHaveLength(1)
    await router.replace({ query: { period: '90d' } })
    await flushPromises()
    expect(run).toHaveBeenLastCalledWith('availability', expect.objectContaining({ period: '90d', site: null }))
    wrapper.unmount()
  })

  test('a failed load says so and offers a retry', async () => {
    vi.spyOn(reportsService, 'run').mockRejectedValue(Object.assign(new Error('x'), { userMessage: 'Server unreachable' }))
    const wrapper = await open('/reports/availability')
    expect(wrapper.text()).toContain('Server unreachable')
    expect(wrapper.text()).toContain('Retry')
    wrapper.unmount()
  })

  test('the dashboard shows only figures with a report behind them, and nothing on failure', async () => {
    const mountCards = async () => {
      const wrapper = mount(ReportCards, { global: { plugins: [vuetify()], stubs: { RouterLink: true } } })
      await flushPromises()
      return wrapper
    }
    vi.spyOn(reportsService, 'run').mockResolvedValueOnce(report()).mockRejectedValueOnce(new Error('x'))
    const wrapper = await mountCards()
    expect(wrapper.text()).toContain('99.98%')
    expect(wrapper.text()).not.toContain('Alerts opened')
    expect((await mountCards()).text()).toBe('')
  })
})
