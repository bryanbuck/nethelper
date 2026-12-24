// Acknowledge offline devices: the selection-bar menu, what it changes on the
// page at once, and the message that says what was left alone.
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import OfflineAckMenu from '@/components/devices/OfflineAckMenu.vue'
import { offlineAckMessage } from '@/composables/useOfflineAck'
import deviceService from '@/services/device.service'
import { useDevicesStore } from '@/stores/devices'
import { useNotificationsStore } from '@/stores/notifications'
import { displayStatus } from '@/models/Device'

// Vuetify's menu positioning uses both; jsdom has neither.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const down = { id: 'd1', managementMode: 'direct', pingStatus: 'offline', offlineAckedAt: null }
const up = { id: 'd2', managementMode: 'direct', pingStatus: 'online', offlineAckedAt: null }

let wrapper
let store
let notifications
async function choose(title, ids = ['d1', 'd2']) {
  wrapper = mount(OfflineAckMenu, {
    props: { deviceIds: ids }, attachTo: document.body, global: { plugins: [createVuetify({ components, directives })] }
  })
  await wrapper.find('button').trigger('click')
  await flushPromises()
  const item = [...document.querySelectorAll('.v-list-item')].find((el) => el.textContent.includes(title))
  item.click()
  await flushPromises()
}

describe('acknowledge offline devices', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    store = useDevicesStore()
    store.devices = [{ ...down }, { ...up }]
    notifications = useNotificationsStore()
    vi.spyOn(notifications, 'showSuccess').mockImplementation(() => {})
    vi.spyOn(notifications, 'showError').mockImplementation(() => {})
  })
  afterEach(() => {
    wrapper?.unmount()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  test('marks the offline ones only and says how many were not', async () => {
    const send = vi.spyOn(deviceService, 'setAcknowledged').mockResolvedValue({ updated: 1, notOffline: 1 })
    await choose('Acknowledge offline devices')
    expect(send).toHaveBeenCalledWith(['d1', 'd2'], true)
    expect(store.devices.map(displayStatus)).toEqual(['acknowledged', 'online'])
    expect(store.devices[1].offlineAckedAt).toBeNull()
    expect(notifications.showSuccess).toHaveBeenCalledWith('Acknowledged 1 device (1 not offline)')
    expect(wrapper.emitted('done')).toHaveLength(1)
  })

  test('takes it back', async () => {
    store.devices[0].offlineAckedAt = '2026-12-23T10:00:00Z'
    vi.spyOn(deviceService, 'setAcknowledged').mockResolvedValue({ updated: 1 })
    await choose('Remove acknowledgement')
    expect(displayStatus(store.devices[0])).toBe('offline')
  })

  test('a failure changes nothing', async () => {
    vi.spyOn(deviceService, 'setAcknowledged').mockRejectedValue(new Error('No'))
    await choose('Acknowledge offline devices')
    expect(displayStatus(store.devices[0])).toBe('offline')
    expect(notifications.showError).toHaveBeenCalledWith('No', 'Not acknowledged')
    expect(wrapper.emitted('done')).toBeUndefined()
  })

  test('messages', () => {
    expect(offlineAckMessage(true, 3, { updated: 3, notOffline: 0 })).toBe('Acknowledged 3 devices')
    expect(offlineAckMessage(true, 4, { updated: 1, notOffline: 2 })).toBe('Acknowledged 1 device (1 already acknowledged, 2 not offline)')
    expect(offlineAckMessage(true, 2, { updated: 0, notOffline: 2 })).toBe('Nothing to acknowledge: 2 not offline')
    expect(offlineAckMessage(false, 2, { updated: 2 })).toBe('Acknowledgement removed from 2 devices')
    expect(offlineAckMessage(false, 2, { updated: 0 })).toBe('None of these devices was acknowledged')
  })
})
