// The hourly ping history on the device page: the model's pure helpers, the
// History tab's response-time lane, and the monthly availability card.
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { vi } from 'vitest'
import deviceService from '@/services/device.service'
import { useAuthStore } from '@/stores/auth'
import {
  rttScale, rttColumn, rttLines, rttTotals, monthUptimeInfo, monthRows, browserTimeZone, rttBucketMs, rttGroup, HOUR_MS
} from '@/models/ping-history'

vi.mock('@/composables/useWebSocket', () => ({ useWebSocket: () => ({ on: vi.fn(), off: vi.fn() }) }))

const { default: DeviceHistoryPanel } = await import('@/components/devices/DeviceHistoryPanel.vue')
const { default: DeviceMonthlyAvailabilityCard } = await import('@/components/devices/DeviceMonthlyAvailabilityCard.vue')

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })
const vuetify = () => createVuetify({ components, directives })

const point = (over = {}) => ({
  at: '2026-12-19T10:00:00.000Z', checks: 60, answered: 60, offline: 0, lossPct: 0, minMs: 2, avgMs: 4, maxMs: 9, ...over,
})

describe('ping history model', () => {
  test('the scale is a round number above most hours, so one spike does not flatten the rest', () => {
    expect(rttScale([])).toBe(5)
    expect(rttScale([point({ maxMs: 3 })])).toBe(5)
    const many = Array.from({ length: 40 }, () => point({ maxMs: 12 }))
    expect(rttScale([...many, point({ maxMs: 900 })])).toBe(20)
    expect(rttScale([point({ maxMs: 60000 })])).toBe(10000)
  })

  test('a column is a min-max band with an average tick, tinted by loss', () => {
    expect(rttColumn(point(), 10)).toEqual({ state: 'ok', band: { bottom: 20, height: 70 }, avg: 40, clipped: false })
    expect(rttColumn(point({ lossPct: 5, answered: 57 }), 10).state).toBe('loss')
    expect(rttColumn(point({ maxMs: 50 }), 10)).toMatchObject({ clipped: true, band: { bottom: 20, height: 80 } })
    expect(rttColumn(point({ answered: 0, lossPct: 100, avgMs: null, minMs: null, maxMs: null }), 10))
      .toEqual({ state: 'down', band: null, avg: null, clipped: false })
    expect(rttColumn(point({ checks: 0 }), 10).state).toBe('none')
    // A flat hour still shows a sliver of band
    expect(rttColumn(point({ minMs: 4, maxMs: 4 }), 10).band.height).toBe(2)
  })

  test('tooltip lines say what was measured', () => {
    expect(rttLines(point())).toEqual(['Average 4 ms (min 2 ms, max 9 ms)', 'Answered all 60 checks'])
    expect(rttLines(point({ answered: 57, lossPct: 5, offline: 2 }))).toEqual([
      'Average 4 ms (min 2 ms, max 9 ms)', 'No reply to 3 of 60 checks (5%)', 'Offline for 2 of them',
    ])
    expect(rttLines(point({ answered: 0, lossPct: 100, avgMs: null })))
      .toEqual(['No reply to 60 of 60 checks (100%)'])
  })

  test('a reply under a millisecond reads <1 ms, not 0', () => {
    expect(rttLines(point({ minMs: 0, avgMs: 0, maxMs: 1 }))[0]).toBe('Average <1 ms (min <1 ms, max 1 ms)')
    expect(monthRows([{ month: '2026-12', avgMs: 0, lossPct: 0, from: new Date(2026, 11, 1).toISOString() }])[0].avgText).toBe('<1 ms')
  })

  test('totals weight the average by replies and loss by checks', () => {
    expect(rttTotals([point({ avgMs: 10, answered: 30, checks: 60, lossPct: 50 }), point({ avgMs: 4 })]))
      .toEqual({ checks: 120, avgMs: 6, lossPct: 25 })
    expect(rttTotals([])).toEqual({ checks: 0, avgMs: null, lossPct: null })
  })

  test('a month reads 100% only when no check left the device offline', () => {
    expect(monthUptimeInfo({ uptimePct: 100, offline: 0 })).toEqual({ text: '100%', color: 'success' })
    expect(monthUptimeInfo({ uptimePct: 100, offline: 1 }).text).toBe('99.9%')
    expect(monthUptimeInfo({ uptimePct: 97 }).color).toBe('warning')
    expect(monthUptimeInfo({ uptimePct: 90 }).color).toBe('error')
    expect(monthUptimeInfo({ uptimePct: null }).text).toBe('No data')
  })

  test('month rows mark the current month and a month whose data starts late', () => {
    const now = new Date(2026, 11, 19, 12)
    const rows = monthRows([
      { month: '2026-12', uptimePct: 100, offline: 0, avgMs: 4, lossPct: 0, checks: 10, from: new Date(2026, 11, 1, 0).toISOString() },
      { month: '2026-11', uptimePct: 99.5, offline: 3, avgMs: null, lossPct: null, checks: 0, from: new Date(2026, 10, 20, 7).toISOString() },
    ], now)
    expect(rows[0]).toMatchObject({ key: '2026-12', current: true, partialFrom: null, avgText: '4 ms', lossText: '0%' })
    expect(rows[1]).toMatchObject({ key: '2026-11', current: false, avgText: '—', lossText: '—' })
    expect(rows[1].partialFrom).toEqual(new Date(2026, 10, 20, 7))
    expect(rows[1].label).toMatch(/2026/)
  })

  test('the browser\'s time zone is an IANA name', () => {
    expect(browserTimeZone()).toMatch(/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$|^UTC$/)
  })
})

describe('History tab response-time lane', () => {
  const history = (responseTime) => ({
    from: '2026-12-19T00:00:00Z',
    to: '2026-12-19T12:00:00Z',
    lanes: [{ key: 'ping', label: 'Ping', segments: [] }],
    markers: [],
    responseTime,
  })
  const mountPanel = async (data) => {
    setActivePinia(createPinia())
    useAuthStore().user = { id: 'u1', role: 'viewer' }
    vi.spyOn(deviceService, 'getDeviceHistory').mockResolvedValue(data)
    const wrapper = mount(DeviceHistoryPanel, { props: { device: { id: 'd1' } }, global: { plugins: [vuetify()] } })
    await flushPromises()
    return wrapper
  }
  afterEach(() => vi.restoreAllMocks())

  test('draws one column per hour, with totals for the time shown', async () => {
    const wrapper = await mountPanel(history([
      point({ at: '2026-12-19T09:00:00.000Z' }),
      point({ at: '2026-12-19T10:00:00.000Z', answered: 0, lossPct: 100, avgMs: null, minMs: null, maxMs: null, offline: 60 }),
    ]))
    expect(wrapper.text()).toContain('Response time')
    expect(wrapper.findAll('.rtt-column')).toHaveLength(2)
    expect(wrapper.findAll('.rtt-down')).toHaveLength(1)
    expect(wrapper.text()).toContain('Average response: 4 ms')
    expect(wrapper.text()).toContain('Pings lost: 50%')
    wrapper.unmount()
  })

  test('no lane when the device was not pinged in the window', async () => {
    const wrapper = await mountPanel(history([]))
    expect(wrapper.find('.rtt-track').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Average response')
    wrapper.unmount()
  })
})

describe('monthly availability card', () => {
  afterEach(() => vi.restoreAllMocks())

  test('asks in the browser\'s time zone and lists the months it has', async () => {
    const get = vi.spyOn(deviceService, 'getDeviceAvailability').mockResolvedValue({
      timeZone: 'UTC',
      retentionDays: 90,
      months: [{ month: '2026-11', uptimePct: 98.2, offline: 4, avgMs: 3, lossPct: 1.8, checks: 900, from: '2026-11-01T00:00:00.000Z' }],
    })
    const wrapper = mount(DeviceMonthlyAvailabilityCard, { props: { deviceId: 'd1' }, global: { plugins: [vuetify()] } })
    await flushPromises()
    expect(get).toHaveBeenCalledWith('d1', { tz: browserTimeZone(), months: 13 })
    expect(wrapper.text()).toContain('Availability by month')
    expect(wrapper.text()).toContain('98.2%')
    expect(wrapper.text()).toContain('1.8%')
    expect(wrapper.text()).toContain('kept per hour for 90 days')
    wrapper.unmount()
  })

  test('shows nothing without data, and a retry on a failed load', async () => {
    vi.spyOn(deviceService, 'getDeviceAvailability').mockResolvedValueOnce({ months: [], retentionDays: 90 })
    const empty = mount(DeviceMonthlyAvailabilityCard, { props: { deviceId: 'd1' }, global: { plugins: [vuetify()] } })
    await flushPromises()
    expect(empty.text()).toBe('')
    empty.unmount()

    vi.spyOn(deviceService, 'getDeviceAvailability').mockRejectedValueOnce(Object.assign(new Error('x'), { userMessage: 'Server unreachable' }))
    const failed = mount(DeviceMonthlyAvailabilityCard, { props: { deviceId: 'd1' }, global: { plugins: [vuetify()] } })
    await flushPromises()
    expect(failed.text()).toContain('Server unreachable')
    expect(failed.findAll('button').some((b) => b.text() === 'Retry')).toBe(true)
    failed.unmount()
  })
})

describe('grouping hours on a wide view', () => {
  const T = Date.parse('2026-12-01T00:00:00Z')
  const hour = (i, extra) => ({ at: new Date(T + i * HOUR_MS).toISOString(), checks: 60, answered: 60, offline: 0, lossPct: 0, minMs: 1, avgMs: 3, maxMs: 5, ...extra })

  it('keeps hours up to a week and folds wider views into whole-hour columns', () => {
    expect(rttBucketMs(7 * 24 * HOUR_MS)).toBe(HOUR_MS)
    expect(rttBucketMs(30 * 24 * HOUR_MS)).toBe(3 * HOUR_MS)
    expect(rttBucketMs(90 * 24 * HOUR_MS)).toBe(12 * HOUR_MS)
    expect(rttBucketMs(400 * 24 * HOUR_MS)).toBe(24 * HOUR_MS)
  })

  it('adds checks, keeps the extremes, weighs the average by replies and spans the hourly averages', () => {
    const points = [hour(0), hour(1, { answered: 30, lossPct: 50, avgMs: 9, maxMs: 40 }), hour(2, { checks: 60, answered: 0, offline: 60, lossPct: 100, minMs: null, avgMs: null, maxMs: null }), hour(12)]
    const [first, second] = rttGroup(points, 12 * HOUR_MS)
    expect(first).toMatchObject({
      at: new Date(T).toISOString(), spanMs: 12 * HOUR_MS, hours: 3, checks: 180, answered: 90, offline: 60,
      minMs: 1, maxMs: 40, avgLowMs: 3, avgHighMs: 9, avgMs: 5, lossPct: 50
    })
    expect(second).toMatchObject({ hours: 1, avgMs: 3 })
  })

  it('draws a grouped column from its lowest to highest hourly average, on a scale from those', () => {
    const [g] = rttGroup([hour(0, { maxMs: 400 }), hour(1, { avgMs: 7, maxMs: 300 })], 6 * HOUR_MS)
    expect(rttScale([g])).toBe(10)
    const col = rttColumn(g, 10)
    expect(col.band).toEqual({ bottom: 30, height: 40 })
    expect(col.clipped).toBe(false)
    expect(rttLines(g)).toContain('Hourly averages 3 ms to 7 ms over 2 hours')
  })

  it('leaves one-hour columns as they are, with their span', () => {
    expect(rttGroup([hour(0)], HOUR_MS)).toEqual([{ ...hour(0), spanMs: HOUR_MS }])
  })
})

describe('a grouped column with an hour of no reply', () => {
  const T = Date.parse('2026-12-01T00:00:00Z')
  it('stays "down" so a short outage is not lost in a wide column, band still drawn', () => {
    const pts = [
      { at: new Date(T).toISOString(), checks: 60, answered: 60, offline: 0, lossPct: 0, minMs: 1, avgMs: 3, maxMs: 5 },
      { at: new Date(T + HOUR_MS).toISOString(), checks: 60, answered: 0, offline: 60, lossPct: 100, minMs: null, avgMs: null, maxMs: null }
    ]
    const [g] = rttGroup(pts, 12 * HOUR_MS)
    expect(g.downHours).toBe(1)
    const col = rttColumn(g, 5)
    expect(col.state).toBe('down')
    expect(col.band).not.toBeNull()
    expect(rttLines(g)).toContain('No reply at all in 1 of 2 hours')
  })
})
