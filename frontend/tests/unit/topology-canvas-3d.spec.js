// The 3D map without WebGL (jsdom has none, like many remote desktops): it
// says so and offers the way back, instead of a blank card.
import { mount } from '@vue/test-utils'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { themes } from '@/plugins/themes'
import TopologyCanvas3D from '@/components/topology/TopologyCanvas3D.vue'

const graph = {
  nodes: [{ id: 'device:a', kind: 'device', data: { name: 'a', pingStatus: 'online' } }],
  edges: [],
  vxlan: { tunnels: [], vnis: [], unresolved: [] }
}

test('no WebGL: a note and Back to 2D', async () => {
  const wrapper = mount(TopologyCanvas3D, {
    props: { graph },
    global: { plugins: [createVuetify({ components, directives, theme: { defaultTheme: 'light', themes } })] }
  })
  await wrapper.vm.$nextTick()
  expect(wrapper.text()).toMatch(/needs WebGL/)
  expect(wrapper.find('canvas').exists()).toBe(false)
  await wrapper.find('.v-alert .v-btn').trigger('click')
  expect(wrapper.emitted('leave')).toHaveLength(1)
  // The exposed camera calls are safe with nothing drawn.
  expect(() => { wrapper.vm.fit(); wrapper.vm.focusNode('device:a') }).not.toThrow()
  wrapper.unmount()
})
