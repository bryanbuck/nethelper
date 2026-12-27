// The Activity page's device-group and text filters: what the feed is asked
// for, and that they live in the URL.
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { createRouter, createMemoryHistory } from 'vue-router'
import { vi } from 'vitest'
import activityService from '@/services/activity.service'
import deviceService from '@/services/device.service'

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

vi.mock('@/composables/useWebSocket', () => ({ useWebSocket: () => ({ on: () => {}, off: () => {} }) }))

const { default: ActivityView } = await import('@/views/activity/ActivityView.vue')

async function open(url) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/activity', component: ActivityView }] })
  await router.push(url)
  const wrapper = mount(ActivityView, {
    global: { plugins: [createVuetify({ components, directives }), router], stubs: { EventDetailDrawer: true } }
  })
  await flushPromises()
  return { wrapper, router }
}
const lastQuery = () => activityService.list.mock.calls.at(-1)[0]
const field = (wrapper, label) => wrapper.findAllComponents(components.VSelect).find((c) => c.props('label') === label)

describe('Activity filters', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
    vi.spyOn(activityService, 'list').mockResolvedValue({ data: [], nextBefore: null })
    vi.spyOn(deviceService, 'getDeviceGroups').mockResolvedValue([{ id: 'g1', name: 'Core' }])
  })
  afterEach(() => vi.useRealTimers())

  test('a link with a group and text asks for them', async () => {
    const { wrapper } = await open('/activity?groupId=g1&q=uplink')
    expect(activityService.list).toHaveBeenCalledTimes(1)
    expect(lastQuery()).toMatchObject({ groupId: 'g1', q: 'uplink' })
    expect(wrapper.find('input[maxlength="100"]').element.value).toBe('uplink')
  })

  test('typing asks once it settles, and clearing drops the filter from the URL', async () => {
    const { wrapper, router } = await open('/activity')
    vi.useFakeTimers()
    const box = wrapper.findAllComponents(components.VTextField).find((c) => c.props('label') === 'Search')
    await box.setValue('co')
    await box.setValue(' core ')
    expect(activityService.list).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(300)
    vi.useRealTimers()
    await flushPromises()
    expect(activityService.list).toHaveBeenCalledTimes(2)
    expect(lastQuery().q).toBe('core')
    await vi.waitFor(() => expect(router.currentRoute.value.query.q).toBe('core'))

    vi.useFakeTimers()
    await box.setValue(null)
    vi.advanceTimersByTime(300)
    vi.useRealTimers()
    await flushPromises()
    expect(lastQuery().q).toBeNull()
    await vi.waitFor(() => expect(router.currentRoute.value.query.q).toBeUndefined())
  })

  test('a group that was deleted since is dropped; without groups there is no filter', async () => {
    const { wrapper, router } = await open('/activity?groupId=gone')
    expect(field(wrapper, 'Device group').exists()).toBe(true)
    expect(lastQuery().groupId).toBeNull()
    await vi.waitFor(() => expect(router.currentRoute.value.query.groupId).toBeUndefined())

    setActivePinia(createPinia())
    deviceService.getDeviceGroups.mockResolvedValue([])
    expect(field((await open('/activity')).wrapper, 'Device group')).toBeUndefined()
  })
})
