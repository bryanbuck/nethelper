// The Activity detail panel: how the reply of GET /activity/:id is worded, which
// next steps are offered to whom, and the panel itself.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createRequire } from 'node:module'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { h } from 'vue'

const get = vi.fn()
vi.mock('@/services/activity.service', () => ({ default: { get } }))
const handlers = {}
vi.mock('@/composables/useWebSocket', () => ({
  useWebSocket: () => ({ on: (name, fn) => { handlers[name] = fn }, off: () => {} })
}))
vi.mock('vuetify', async (original) => ({ ...(await original()), useDisplay: () => ({ xs: { value: false }, width: { value: 1600 } }) }))
vi.mock('@/components/backups/BackupCompareDialog.vue', () => ({ default: { render: () => null } }))
vi.mock('@/components/devices/DeviceAddressLookup.vue', () => ({ default: { props: ['deviceId'], render: () => h('div', { class: 'lookup' }) } }))

const backend = createRequire(import.meta.url)('../../../backend/src/constants/event-guides.js')
const {
  ackTarget, backupLine, clientLine, configLine, currentLine, deviceStatus, EVENT_ACTIONS, messageLines, nextSteps, portLines, recordedFacts, repeatsLine
} = await import('@/models/event-detail')
const { default: EventDetailDrawer } = await import('@/components/activity/EventDetailDrawer.vue')
const { useAuthStore } = await import('@/stores/auth')

const NOW = new Date('2026-12-20T12:00:00Z').getTime()
const SWITCH = { id: 'd1', name: 'SW1', type: 'switch', platform: 'aos-cx', managementMode: 'direct', pingStatus: 'offline', ipAddress: '10.0.0.1' }
const make = (extra = {}) => ({
  item: { id: 'event:1', kind: 'event', type: 'ping.offline', at: '2026-12-20T10:00:00Z', deviceId: 'd1', data: { previous: 'online' }, device: SWITCH },
  alert: null,
  device: SWITCH,
  current: { state: 'ongoing', since: '2026-12-20T10:00:00Z', until: null, before: null },
  guide: { key: 'event:ping.offline', match: 'exact', title: 'Stopped answering ping', meaning: 'Several pings got no answer.', checks: ['Check that it has power.'], actions: ['address-lookup', 'history', 'map'], blocks: [], doc: null },
  repeats: { type: 'ping.offline', days: 30, count: 6, times: [] },
  nearby: { minutes: 15, total: 0, items: [] },
  openAlerts: [],
  blocks: {},
  ...extra
})

test('every action a backend guide may name exists here, and no other', () => {
  expect(Object.keys(EVENT_ACTIONS).sort()).toEqual([...backend.ACTIONS].sort())
})

describe('is it still so', () => {
  test('an outage is ongoing or over; a recovery is good news and tells how long the outage was', () => {
    expect(currentLine(make(), NOW)).toMatchObject({ chip: 'Ongoing', color: 'error' })
    expect(currentLine(make(), NOW).text).toMatch(/^For 2 h/)
    expect(currentLine(make({ item: { ...make().item, type: 'port.link.down' } }), NOW)).toMatchObject({ chip: 'Still down', color: undefined })
    const over = make({ current: { state: 'over', since: '2026-12-20T10:00:00Z', until: '2026-12-20T10:40:00Z' } })
    expect(currentLine(over, NOW)).toMatchObject({ chip: 'Over', color: 'success' })
    expect(currentLine(over, NOW).text).toMatch(/lasted 40 min/)
    const back = make({
      item: { ...make().item, type: 'ping.online' },
      current: { state: 'ongoing', since: '2026-12-20T11:00:00Z', until: null, before: { type: 'ping.offline', at: '2026-12-20T10:20:00Z' } }
    })
    expect(currentLine(back, NOW)).toMatchObject({ chip: 'Still so', color: 'success' })
    expect(currentLine(back, NOW).text).toMatch(/took 40 min/)
  })
  test('a moment says nothing, except an alarm its cloud never ends', () => {
    const moment = { state: 'moment', since: '2026-12-20T10:00:00Z', until: null }
    expect(currentLine(make({ current: moment }))).toBeNull()
    expect(currentLine(make({ current: moment, item: { ...make().item, kind: 'cloud-alarm', type: 'cloud-alarm.event' } })).chip).toBe('One-time event')
  })
  test('an acknowledged alert says who', () => {
    const line = currentLine(make({ item: { ...make().item, kind: 'alert', type: 'alert.opened' }, alert: { id: 'a1', status: 'acknowledged', acknowledgedBy: { name: 'Sam' } } }), NOW)
    expect(line.chip).toBe('Acknowledged')
    expect(line.text).toMatch(/by Sam/)
  })
})

test('how often, recorded facts and related data in words', () => {
  expect(deviceStatus(SWITCH).text).toBe('Now offline')
  expect(deviceStatus({ ...SWITCH, offlineAckedAt: '2026-12-20T11:00:00Z' }).text).toBe('Now offline, acknowledged')
  const cleared = { kind: 'cloud-alarm', type: 'cloud-alarm.cleared', provider: 'aruba_central', name: 'Port Flaps', status: 'cleared', summary: '216 flaps on 1/1/13', data: {} }
  expect(messageLines({ item: cleared })[0]).toBe('216 flaps on 1/1/13')
  expect(repeatsLine({ type: 'ping.offline', count: 6, days: 30 })).toBe('Stopped answering ping 6 times in the last 30 days')
  expect(repeatsLine({ type: 'alert', count: 1, days: 30 })).toBe('Only time in the last 30 days')
  const alarm = { kind: 'cloud-alarm', type: 'cloud-alarm.raised', provider: 'juniper_mist', siteName: 'Branch', incidents: 3, data: { ports: ['ge-0/0/4'], vlans: [20] } }
  expect(recordedFacts({ item: alarm }).map((f) => f.label)).toEqual(['Port', 'Raised by', 'Site', 'VLAN', 'Incidents'])
  expect(portLines({ linkUp: false, vlan: { untagged: 1, tagged: [1, 10, 20] }, note: { label: 'Printer', location: 'Hall' } }))
    .toEqual(['Link down', 'Note: Printer, Hall', 'VLAN: untagged 1, tagged 10, 20'])
  expect(clientLine({ mac: 'aa:bb:cc:00:00:01', ip: '10.0.0.9', vendor: 'Epson', state: 'present' })).toEqual({ name: 'Epson', detail: '10.0.0.9, aa:bb:cc:00:00:01 · on the port now' })
  expect(configLine({ change: null, days: 7 })).toMatch(/No config change found in the 7 days/)
  expect(configLine({ change: { createdAt: '2026-12-20T08:00:00Z' } }, '2026-12-20T10:00:00Z')).toMatch(/2 h.* before this/)
  expect(backupLine({ lastSuccessAt: null, failed: null })).toBe('No good backup yet.')
})

describe('next steps', () => {
  const ids = (detail, role) => nextSteps(detail, role).map((s) => s.id)
  test('only what makes sense for the device and the role', () => {
    expect(ids(make(), 'operator')).toEqual(['address-lookup', 'history', 'map'])
    expect(ids(make(), 'viewer')).toEqual(['history', 'map'])
    expect(ids(make({ device: { ...SWITCH, pingStatus: 'online' } }), 'operator')).toEqual(['history', 'map'])
    expect(ids(make({ device: { ...SWITCH, type: 'endpoint' } }), 'viewer')).toEqual(['history'])
    expect(ids(make({ device: null }), 'admin')).toEqual([])
  })
  test('every action with a place to go leads there', () => {
    const detail = make({
      guide: { actions: backend.ACTIONS },
      item: { ...make().item, data: { automationId: 'x1' } },
      blocks: { port: [{ port: '1/1/5' }], config: { change: { id: 'b2' }, previous: { id: 'b1' } }, integration: {}, checks: [{ id: 'c1' }] }
    })
    const steps = nextSteps(detail, 'admin')
    expect(steps.map((s) => s.id).sort()).toEqual([...backend.ACTIONS].sort())
    expect(steps.filter((s) => !s.to).map((s) => s.id).sort()).toEqual(['address-lookup', 'compare'])
    expect(steps.find((s) => s.id === 'port').to).toEqual({ path: '/devices/d1', query: { tab: 'ports', port: '1/1/5' } })
  })
  test('acknowledge: the open alert, or the offline device behind a status event', () => {
    const alert = { id: 'a1', status: 'open' }
    expect(ackTarget(make({ alert }), 'operator')).toEqual({ kind: 'alert', id: 'a1' })
    expect(ackTarget(make({ alert }), 'viewer')).toBeNull()
    expect(ackTarget(make({ alert: { ...alert, status: 'resolved' } }), 'admin')).toBeNull()
    expect(ackTarget(make(), 'operator')).toEqual({ kind: 'device', id: 'd1' })
    expect(ackTarget(make({ device: { ...SWITCH, offlineAckedAt: '2026-12-20T11:00:00Z' } }), 'operator')).toBeNull()
  })
})

describe('the panel', () => {
  const slot = (tag = 'div') => ({ inheritAttrs: true, setup: (_p, { slots }) => () => h(tag, slots.default?.()) })
  const stubs = {
    VNavigationDrawer: slot('aside'), VBtn: slot('button'), VChip: slot('span'), VAlert: slot(), VAvatar: slot(), VIcon: true, VDivider: true,
    VSpacer: true, VProgressLinear: true, RouterLink: { props: ['to'], setup: (p, { slots }) => () => h('a', { href: typeof p.to === 'string' ? p.to : p.to.path }, slots.default?.()) }
  }
  const open = async (props = {}) => {
    const wrapper = mount(EventDetailDrawer, { props: { itemId: 'event:1', ids: ['event:0', 'event:1', 'event:2'], ...props }, global: { stubs } })
    await flushPromises()
    return wrapper
  }
  beforeEach(() => {
    setActivePinia(createPinia())
    useAuthStore().user = { role: 'viewer' }
    get.mockReset().mockResolvedValue(make())
  })

  test('says what it means, what to check and links the device', async () => {
    const wrapper = await open()
    expect(get).toHaveBeenCalledWith('event:1')
    expect(wrapper.text()).toContain('Several pings got no answer.')
    expect(wrapper.text()).toContain('Check that it has power.')
    expect(wrapper.find('a[href="/devices/d1"]').text()).toBe('SW1')
    expect(wrapper.find('.lookup').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Acknowledge')
  })

  test('steps to the neighbors in the list', async () => {
    const wrapper = await open()
    await wrapper.find('[aria-label="Newer"]').trigger('click')
    await wrapper.find('[aria-label="Older"]').trigger('click')
    expect(wrapper.emitted('step')).toEqual([['event:0'], ['event:2']])
  })

  test('an event that is no longer stored says so', async () => {
    get.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 404 }))
    expect((await open()).text()).toContain('no longer stored')
  })

  test('a slow reply for an item already left is dropped', async () => {
    let answerFirst
    get.mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve }))
    const wrapper = await open()
    get.mockResolvedValue(make({ guide: { ...make().guide, meaning: 'Second' } }))
    await wrapper.setProps({ itemId: 'event:2' })
    await flushPromises()
    answerFirst(make({ guide: { ...make().guide, meaning: 'First' } }))
    await flushPromises()
    expect(wrapper.text()).toContain('Second')
    expect(wrapper.text()).not.toContain('First')
  })

  test('reloads once after a burst of live events about its device, not for another', async () => {
    vi.useFakeTimers()
    try {
      await open()
      handlers['device:event']({ deviceId: 'other' })
      vi.advanceTimersByTime(2000)
      expect(get).toHaveBeenCalledTimes(1)
      handlers['device:event']({ deviceId: 'd1' })
      handlers['alert:new']({ alert: { id: 'a9', deviceId: 'd1' } })
      vi.advanceTimersByTime(2000)
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
