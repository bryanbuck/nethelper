// Over the page (a phone, the dashboard) the detail panel is a temporary Vuetify
// drawer, which closes itself on any route change unless told not to; stepping
// to the next item is one (?item=).
import { expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { createMemoryHistory, createRouter } from 'vue-router'
import { h } from 'vue'

vi.mock('@/services/activity.service', () => ({ default: { get: vi.fn(() => new Promise(() => {})) } }))
vi.mock('@/composables/useWebSocket', () => ({ useWebSocket: () => ({ on: () => {}, off: () => {} }) }))
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const { default: EventDetailDrawer } = await import('@/components/activity/EventDetailDrawer.vue')
const { useEventDetail } = await import('@/composables/useEventDetail')

test('stepping to another item keeps it open; closing clears the address', async () => {
  setActivePinia(createPinia())
  let panel
  const Page = {
    setup() {
      panel = useEventDetail()
      return () => h(components.VLayout, () => h(EventDetailDrawer, { besideFrom: 0, itemId: panel.openId.value, onClose: panel.close }))
    }
  }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/activity', component: Page }] })
  await router.push('/activity?q=sw')
  const wrapper = mount({ render: () => h(components.VApp, () => h(Page)) }, { global: { plugins: [router, createVuetify({ components, directives })] } })
  panel.open('event:1')
  const active = () => wrapper.find('.v-navigation-drawer--active').exists()
  await vi.waitFor(() => expect(active()).toBe(true))
  panel.open('event:2', { replace: true })
  await vi.waitFor(() => expect(router.currentRoute.value.query.item).toBe('event:2'))
  for (let i = 0; i < 5; i++) await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ q: 'sw', item: 'event:2' })
  expect(active()).toBe(true)

  await wrapper.find('[aria-label="Close"]').trigger('click')
  await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ q: 'sw' }))
  wrapper.unmount()
})
