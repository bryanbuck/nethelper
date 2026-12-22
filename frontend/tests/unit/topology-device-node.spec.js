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
