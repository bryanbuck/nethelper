import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import DeviceStatusStrip from '@/components/devices/DeviceStatusStrip.vue'
import { useElementWidth } from '@/composables/useElementWidth'

const items = [
  { key: 'online', status: 'online', label: 'Online', count: 1190, color: 'success', icon: 'mdi-check-circle', active: false },
  { key: 'offline', status: 'offline', label: 'Offline', count: 41, color: 'error', icon: 'mdi-close-circle', active: true },
  { key: 'total', status: null, label: 'Total', count: 1231, color: 'primary', icon: 'mdi-devices', active: false },
]

describe('DeviceStatusStrip', () => {
  const strip = () => mount(DeviceStatusStrip, {
    props: { items },
    global: { plugins: [createVuetify({ components })] },
  })

  it('shows each count with its label and marks the active one', () => {
    const tiles = strip().findAll('.status-tile')
    expect(tiles.map((t) => t.text())).toEqual(['1190Online', '41Offline', '1231Total'])
    expect(tiles.map((t) => t.attributes('aria-pressed'))).toEqual(['false', 'true', 'false'])
    expect(tiles[1].find('.mdi-filter').exists()).toBe(true)
  })

  it('emits the status to filter by, null for the total', async () => {
    const wrapper = strip()
    const tiles = wrapper.findAll('.status-tile')
    await tiles[0].trigger('click')
    await tiles[2].trigger('click')
    expect(wrapper.emitted('select')).toEqual([['online'], [null]])
  })
})

describe('useElementWidth', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('follows the element, and stops when it goes away', async () => {
    const observers = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; observers.push(this) }
      observe(el) { this.el = el }
      disconnect() { this.gone = true }
    })
    const show = ref(true)
    let width
    const wrapper = mount({
      setup() {
        const row = ref(null)
        width = useElementWidth(row)
        return { row, show }
      },
      template: '<section><div v-if="show" ref="row" /></section>',
    })
    await nextTick()
    expect(width.value).toBe(null)

    Object.defineProperty(observers[0].el, 'offsetWidth', { value: 640 })
    observers[0].callback()
    expect(width.value).toBe(640)

    show.value = false
    await nextTick()
    await nextTick()
    expect(width.value).toBe(null)
    expect(observers[0].gone).toBe(true)
    wrapper.unmount()
  })
})
