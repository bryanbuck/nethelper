// Watch dialog, bulk from Discovery: by default each host keeps its own
// category guess (one request per category), and a category picked by hand
// applies to all.
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { vi } from 'vitest'

vi.mock('@/services/discovery.service', () => ({
  default: {
    watchDevices: vi.fn(async (ids) => ({ watched: ids.map((id) => ({ id: `w-${id}`, name: id })), failed: [] })),
    importDevice: vi.fn()
  }
}))
vi.mock('@/services/device.service', () => ({ default: { createDevice: vi.fn(), updateDevice: vi.fn() } }))

const { default: discoveryService } = await import('@/services/discovery.service')
const { default: WatchDeviceDialog } = await import('@/components/devices/WatchDeviceDialog.vue')

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const HOSTS = [
  { id: 'ups', ipAddress: '192.168.0.15', vendor: 'APC', hostname: null },
  { id: 'pi', ipAddress: '192.168.0.71', vendor: 'Raspberry Pi', hostname: 'pi' },
  { id: 'nas', ipAddress: '192.168.0.20', vendor: 'Synology', hostname: 'nas' },
  { id: 'nas2', ipAddress: '192.168.0.21', vendor: 'Synology', hostname: null }
]

const mountDialog = async (discovered) => {
  const wrapper = mount(WatchDeviceDialog, {
    props: { modelValue: true, discovered },
    global: { plugins: [createVuetify({ components, directives })] },
    attachTo: document.body
  })
  await flushPromises()
  return wrapper
}

describe('watch dialog: bulk from Discovery', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  test('guesses each host by default and sends one request per category', async () => {
    const wrapper = await mountDialog(HOSTS)
    expect(wrapper.vm.form.category).toBe('guess-each')
    expect(document.body.textContent.match(/Categories:[^.]*?Server/)?.[0]).toBe('Categories: 1 UPS / power, 1 IoT device, 2 Server')
    await wrapper.vm.save()
    const calls = discoveryService.watchDevices.mock.calls.map(([ids, opts]) => [ids, opts.category])
    expect(calls).toEqual([[['ups'], 'ups'], [['pi'], 'iot'], [['nas', 'nas2'], 'server']])
    expect(wrapper.emitted('watched')[0][0].watched).toHaveLength(4)
    wrapper.unmount()
  })

  test('a category picked by hand applies to every host', async () => {
    const wrapper = await mountDialog(HOSTS)
    wrapper.vm.form.category = 'camera'
    await wrapper.vm.save()
    expect(discoveryService.watchDevices).toHaveBeenCalledTimes(1)
    expect(discoveryService.watchDevices).toHaveBeenCalledWith(['ups', 'pi', 'nas', 'nas2'], expect.objectContaining({ category: 'camera' }))
    wrapper.unmount()
  })

  test('the alert delay goes with the watch: rule default unless picked', async () => {
    const wrapper = await mountDialog(HOSTS.slice(0, 2))
    wrapper.vm.form.category = 'camera'
    wrapper.vm.form.alertWhenOffline = true
    await wrapper.vm.save()
    expect(discoveryService.watchDevices.mock.calls[0][1]).toMatchObject({ alertWhenOffline: true, alertDelaySeconds: null })
    wrapper.unmount()

    const again = await mountDialog(HOSTS.slice(0, 2))
    Object.assign(again.vm.form, { category: 'camera', alertWhenOffline: true, alertDelay: 0 })
    await again.vm.save()
    expect(discoveryService.watchDevices.mock.calls[1][1]).toMatchObject({ alertDelaySeconds: 0 })
    again.unmount()
  })

  test('one host still gets its own guess, not the bulk option', async () => {
    const wrapper = await mountDialog([HOSTS[0]])
    expect(wrapper.vm.form.category).toBe('ups')
    wrapper.unmount()
  })
})
