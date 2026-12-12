// useWebSocket(): its lifecycle hooks are registered during setup, so the
// status poll stops on unmount and Vue never warns about a hook registered
// with no current instance (it did, on every page load, until 0.9.2-beta.2).
import { vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'

vi.mock('@/services/websocket.service', () => ({
  default: {
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    getStatus: vi.fn(() => ({ connected: true, connecting: false, reconnectAttempts: 0 })),
  },
}))

const { useWebSocket } = await import('@/composables/useWebSocket')
const { useAuthStore } = await import('@/stores/auth')

const Consumer = defineComponent({
  setup() {
    useWebSocket()
    return () => h('div')
  },
})

describe('useWebSocket', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    const pinia = createPinia()
    setActivePinia(pinia)
    useAuthStore().token = 'token'
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('the status poll stops on unmount, with no lifecycle warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const clear = vi.spyOn(globalThis, 'clearInterval')
    const wrapper = mount(Consumer)
    await flushPromises()
    wrapper.unmount()

    expect(clear).toHaveBeenCalledWith(expect.anything())
    const lifecycleWarnings = warn.mock.calls.filter(([msg]) => /no active component instance/.test(String(msg)))
    expect(lifecycleWarnings).toEqual([])
  })

  test('unmounted before the mount finished: no poll is started', async () => {
    const set = vi.spyOn(globalThis, 'setInterval')
    const wrapper = mount(Consumer)
    wrapper.unmount()
    await flushPromises()
    expect(set.mock.calls.filter(([, ms]) => ms === 1000)).toEqual([])
  })
})
