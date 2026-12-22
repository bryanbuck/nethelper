// @vitest-environment jsdom
// Settings -> Data collection: the Port Identity card.
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { createPinia, setActivePinia } from 'pinia'

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
// Vuetify positions an open dialog against the visual viewport, which jsdom lacks.
globalThis.visualViewport ??= {
  width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1, addEventListener () {}, removeEventListener () {}
}

const service = vi.hoisted(() => ({
  getCollectionSettings: vi.fn(),
  saveCollectionSettings: vi.fn(),
  deleteCollectedClients: vi.fn()
}))
vi.mock('@/services/ports.service', () => ({ default: service }))

vi.mock('@/services/reports.service', () => ({
  default: { getConfig: async () => ({ timeZone: null, serverTimeZone: 'UTC', activeTimeZone: 'UTC' }) }
}))

const { default: DataCollectionSettings } = await import('@/components/settings/DataCollectionSettings.vue')

const settings = (over = {}) => ({
  enabled: true,
  intervalMs: 1800000,
  active: true,
  serverDisabled: false,
  limits: { minIntervalMs: 300000, maxIntervalMs: 86400000 },
  stored: { clients: 43, switches: 11, lastSuccessAt: new Date().toISOString() },
  ...over
})

async function render (data) {
  service.getCollectionSettings.mockResolvedValue(data)
  const wrapper = mount(DataCollectionSettings, {
    global: { plugins: [createVuetify({ components, directives }), createPinia()] },
    attachTo: document.body
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

describe('DataCollectionSettings', () => {
  test('shows the state and what is stored; Save is off until something changes', async () => {
    const wrapper = await render(settings())
    expect(wrapper.text()).toContain('Port Identity')
    expect(wrapper.text()).toContain('On')
    expect(wrapper.text()).toContain('43 connected devices stored from 11 switches')
    const save = wrapper.findAll('button').find((b) => b.text() === 'Save')
    expect(save.attributes('disabled')).toBeDefined()
  })

  test('turning it off saves both fields and shows the new state', async () => {
    const wrapper = await render(settings())
    service.saveCollectionSettings.mockResolvedValue(settings({ enabled: false, active: false }))
    await wrapper.find('input[type="checkbox"]').setValue(false)
    const save = wrapper.findAll('button').find((b) => b.text() === 'Save')
    expect(save.attributes('disabled')).toBeUndefined()
    await save.trigger('click')
    await flushPromises()
    expect(service.saveCollectionSettings).toHaveBeenCalledWith({ enabled: false, intervalMs: 1800000 })
    expect(wrapper.text()).toContain('Off')
  })

  test('says when the server turned collection off', async () => {
    const wrapper = await render(settings({ active: false, serverDisabled: true }))
    expect(wrapper.text()).toContain('Off on the server')
    expect(wrapper.text()).toContain('PORT_CLIENTS_ENABLED=false')
  })

  test('nothing stored: the delete button is disabled', async () => {
    const wrapper = await render(settings({ stored: { clients: 0, switches: 0, lastSuccessAt: null } }))
    expect(wrapper.text()).toContain('Nothing collected yet')
    const del = wrapper.findAll('button').find((b) => b.text().includes('Delete collected devices'))
    expect(del.attributes('disabled')).toBeDefined()
  })

  test('delete asks first, then deletes and reloads', async () => {
    const wrapper = await render(settings())
    service.deleteCollectedClients.mockResolvedValue({ clients: 43, readStates: 12 })
    await wrapper.findAll('button').find((b) => b.text().includes('Delete collected devices')).trigger('click')
    await flushPromises()
    expect(service.deleteCollectedClients).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Port labels, notes and note history are kept')
    const confirm = [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Delete')
    confirm.click()
    await flushPromises()
    expect(service.deleteCollectedClients).toHaveBeenCalledTimes(1)
    expect(service.getCollectionSettings).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
