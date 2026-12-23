// The map's device card shows the same status as the rest of the app.
import { shallowMount } from '@vue/test-utils'
import DeviceNode from '@/components/topology/nodes/DeviceNode.vue'

const tooltips = (data) => {
  const wrapper = shallowMount(DeviceNode, {
    props: { data: { name: 'cam', type: 'endpoint', managementMode: 'direct', cloudStatus: 'offline', ...data } },
    global: { stubs: { Handle: true, VTooltip: { props: ['text'], template: '<i class="tip">{{ text }}</i>' } } }
  })
  const texts = wrapper.findAll('.tip').map((t) => t.text())
  wrapper.unmount()
  return texts
}

test.each([
  ['a check that is down wins over a ping reply', { pingStatus: 'online', checkStatus: 'offline' }, 'Offline'],
  ['a check that is up wins over no ping reply', { pingStatus: 'offline', checkStatus: 'online' }, 'Online'],
  ['a check decides without any ping result', { pingStatus: null, checkStatus: 'warning' }, 'Warning'],
  ['ping decides when no check does', { pingStatus: 'online', checkStatus: null }, 'Online'],
  ['nothing observed it', { pingStatus: null, checkStatus: null }, 'Unknown']
])('%s', (_, data, label) => {
  expect(tooltips(data)).toContain(label)
})

test.each([
  ['online', 'compact', ['sw1'], ['10.0.0.1', 'CX 6300', 'Online']],
  ['offline', 'compact', ['sw1', 'Offline'], ['10.0.0.1', 'CX 6300']],
  ['offline', 'standard', ['Offline', '10.0.0.1', 'CX 6300'], ['HQ']],
  ['online', 'detailed', ['10.0.0.1', 'CX 6300', 'HQ', '3 neighbors'], []]
])('%s, %s card', (pingStatus, cards, has, hasNot) => {
  const wrapper = shallowMount(DeviceNode, {
    props: { data: { name: 'sw1', type: 'switch', managementMode: 'direct', ipAddress: '10.0.0.1', model: 'CX 6300', location: 'HQ', topology: { status: 'ok', neighborCount: 3 }, pingStatus, cards } },
    global: { stubs: { Handle: true, VTooltip: true } }
  })
  for (const text of has) expect(wrapper.text()).toContain(text)
  for (const text of hasNot) expect(wrapper.text()).not.toContain(text)
  expect(wrapper.classes()).toContain(`status-${pingStatus}`)
  wrapper.unmount()
})
