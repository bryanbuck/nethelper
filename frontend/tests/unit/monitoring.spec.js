// Settings → Monitoring: the model matches the backend, link templates fill
// per device, the device page's "Open in" button/menu, and the Settings card
// (metrics export switch, device links).
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { vi } from 'vitest'
import { createRequire } from 'node:module'

vi.mock('@/services/monitoring.service', () => ({
  default: { get: vi.fn(), save: vi.fn() }
}))

const { default: monitoringService } = await import('@/services/monitoring.service')
const { default: DeviceExternalLinks } = await import('@/components/devices/DeviceExternalLinks.vue')
const { default: MonitoringSettings } = await import('@/components/settings/MonitoringSettings.vue')
const model = await import('@/models/monitoring')
const backend = createRequire(import.meta.url)('../../../backend/src/constants/monitoring.js')

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const vuetify = () => createVuetify({ components, directives })
const config = (over = {}) => ({ metricsEnabled: false, metricsAvailable: true, metricsActive: false, deviceLinks: [], updatedAt: null, ...over })
const device = { id: 'd1', name: 'core sw/1', ipAddress: '10.0.0.2', serial: null, macAddress: 'aa:bb:cc:00:11:22', model: '6300M', location: 'HQ' }

describe('monitoring: the model', () => {
  test('matches backend constants/monitoring.js', () => {
    expect(model.DEVICE_LINK_PLACEHOLDERS).toEqual(backend.DEVICE_LINK_PLACEHOLDERS)
    expect(model.DEVICE_LINKS).toEqual(backend.DEVICE_LINKS)
    expect(model.CHECK_STATES).toEqual(backend.CHECK_STATES)
    expect(model.PLACEHOLDER_HELP.map((p) => p.placeholder)).toEqual(backend.DEVICE_LINK_PLACEHOLDERS.map((p) => `{{${p}}}`))
  })

  test('fillDeviceLink URL-encodes each value and names what a device lacks', () => {
    expect(model.fillDeviceLink('https://z.example.com/search?q={{name}}&ip={{ ip }}', device))
      .toEqual({ url: 'https://z.example.com/search?q=core%20sw%2F1&ip=10.0.0.2', missing: [] })
    expect(model.fillDeviceLink('https://z.example.com/{{serial}}', device)).toEqual({ url: null, missing: ['serial number'] })
    expect(model.fillDeviceLink('https://{{ip}}/', device).url).toBe('https://10.0.0.2/')
    expect(model.fillDeviceLink('javascript:alert({{name}})', device).url).toBeNull()
  })

  test('templateProblem says what the server would refuse', () => {
    expect(model.templateProblem('')).toMatch(/required/)
    expect(model.templateProblem('ftp://x')).toMatch(/http/)
    expect(model.templateProblem('https://x/{{password}}')).toMatch(/Unknown placeholder \{\{password\}\}/)
    expect(model.templateProblem(`https://x/${'a'.repeat(500)}`)).toMatch(/500/)
    expect(model.templateProblem('https://x/{{name}}')).toBeNull()
  })

  test('metricsEndpoints lists the three paths against the origin', () => {
    expect(model.metricsEndpoints('https://nh.example.com/').map((e) => e.url)).toEqual([
      'https://nh.example.com/metrics', 'https://nh.example.com/metrics/inventory', 'https://nh.example.com/metrics/check'
    ])
  })
})

describe('monitoring: the device page links', () => {
  const mountLinks = async (links) => {
    setActivePinia(createPinia())
    monitoringService.get.mockResolvedValue(config({ deviceLinks: links }))
    const wrapper = mount(DeviceExternalLinks, { props: { device }, global: { plugins: [vuetify()] }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => vi.clearAllMocks())

  test('no links: nothing shown', async () => {
    const wrapper = await mountLinks([])
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })

  test('one link: a button that opens the filled URL in a new tab', async () => {
    const wrapper = await mountLinks([{ label: 'Zabbix', url: 'https://z.example.com/search?q={{name}}' }])
    const link = wrapper.find('a')
    expect(link.text()).toBe('Open in Zabbix')
    expect(link.attributes('href')).toBe('https://z.example.com/search?q=core%20sw%2F1')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    wrapper.unmount()
  })

  test('a link this device lacks a value for is disabled and says why', async () => {
    const wrapper = await mountLinks([{ label: 'Inventory', url: 'https://inv.example.com/{{serial}}' }])
    const button = wrapper.find('.v-btn')
    expect(button.attributes('href')).toBeUndefined()
    expect(button.classes()).toContain('v-btn--disabled')
    expect(button.attributes('title')).toBe('This device has no serial number')
    wrapper.unmount()
  })

  test('several links: a menu', async () => {
    const wrapper = await mountLinks([
      { label: 'Zabbix', url: 'https://z.example.com/{{name}}' },
      { label: 'Grafana', url: 'https://g.example.com/d/x?var-ip={{ip}}' }
    ])
    expect(wrapper.text()).toContain('Open in…')
    expect(wrapper.vm.entries.map((e) => e.url)).toEqual(['https://z.example.com/core%20sw%2F1', 'https://g.example.com/d/x?var-ip=10.0.0.2'])
    wrapper.unmount()
  })
})

describe('monitoring: the Settings card', () => {
  const mountCard = async (data) => {
    setActivePinia(createPinia())
    monitoringService.get.mockResolvedValue(data)
    const wrapper = mount(MonitoringSettings, { global: { plugins: [vuetify()] }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => vi.clearAllMocks())

  test('off by default; turning it on saves only the switch', async () => {
    monitoringService.save.mockResolvedValue(config({ metricsEnabled: true, metricsActive: true }))
    const wrapper = await mountCard(config())
    expect(wrapper.text()).toContain('Off')
    wrapper.vm.form.metricsEnabled = true
    await wrapper.vm.saveMetrics()
    expect(monitoringService.save).toHaveBeenCalledWith({ metricsEnabled: true })
    await flushPromises()
    expect(wrapper.vm.stateChip.label).toBe('On')
    wrapper.unmount()
  })

  test('the server\'s hard off is explained', async () => {
    const wrapper = await mountCard(config({ metricsEnabled: true, metricsAvailable: false }))
    expect(wrapper.text()).toContain('METRICS_ENABLED=false')
    expect(wrapper.vm.stateChip.label).toBe('Off on the server')
    wrapper.unmount()
  })

  test('device links: add, save trimmed; an invalid template is not sent', async () => {
    monitoringService.save.mockImplementation(async ({ deviceLinks }) => config({ deviceLinks }))
    const wrapper = await mountCard(config())
    wrapper.vm.addLink()
    await flushPromises()
    Object.assign(wrapper.vm.links[0], { label: ' Zabbix ', url: 'https://z.example.com/{{bogus}}' })
    await wrapper.vm.saveLinks()
    expect(monitoringService.save).not.toHaveBeenCalled()
    wrapper.vm.links[0].url = ' https://z.example.com/search?q={{name}} '
    expect(wrapper.vm.linksDirty).toBe(true)
    await wrapper.vm.saveLinks()
    expect(monitoringService.save).toHaveBeenCalledWith({ deviceLinks: [{ label: 'Zabbix', url: 'https://z.example.com/search?q={{name}}' }] })
    await flushPromises()
    expect(wrapper.vm.linksDirty).toBe(false)
    expect(wrapper.vm.exampleFor('https://z.example.com/search?q={{name}}')).toBe('Example: https://z.example.com/search?q=core-sw1')
    wrapper.unmount()
  })
})
