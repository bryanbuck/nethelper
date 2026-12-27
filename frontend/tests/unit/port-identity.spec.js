// Port Identity: the display model against the backend's aging constants, and
// the device page's Ports tab (service mocked).
import { createRequire } from 'node:module'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { createRouter, createMemoryHistory } from 'vue-router'
import { vi } from 'vitest'
import portsService from '@/services/ports.service'
import deviceService from '@/services/device.service'
import { useAuthStore } from '@/stores/auth'
import { useSettingsStore } from '@/stores/settings'
import ApiCredentialFormDialog from '@/components/settings/ApiCredentialFormDialog.vue'
import {
  FRESHNESS, GONE_REASONS, SOURCES, PORT_KINDS, NOTE_KINDS, NOTE_KIND_ITEMS,
  clientTitle, profileText, freshnessText, portKey, readAvailability, accessProblemBanner, poeChip, collectionOffText, intervalItemsFor,
  stpChip, cloudAlarmChips, STP_REASONS
} from '@/models/port-clients'

// Vuetify's data table and slide groups observe their size; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
// Its dialogs position against the visual viewport, which jsdom lacks too.
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/services/ports/client-aging.js')

const handlers = {}
vi.mock('@/composables/useWebSocket', () => ({
  useWebSocket: () => ({
    on: (event, fn) => { handlers[event] = fn },
    off: (event) => { delete handlers[event] }
  })
}))

const { default: DevicePortsPanel } = await import('@/components/devices/DevicePortsPanel.vue')

describe('models/port-clients', () => {
  test('value lists mirror backend client-aging.js', () => {
    expect(Object.keys(FRESHNESS).sort()).toEqual([...backend.FRESHNESS].sort())
    expect(Object.keys(GONE_REASONS).sort()).toEqual([...backend.GONE_REASONS].sort())
    expect(Object.keys(SOURCES).sort()).toEqual([...backend.SOURCES].sort())
    expect(Object.keys(PORT_KINDS).sort()).toEqual([...backend.PORT_KINDS].sort())
    expect(NOTE_KINDS).toEqual([...backend.NOTE_KINDS])
    expect(NOTE_KIND_ITEMS.map((i) => i.value)).toEqual([...backend.NOTE_KINDS])
  })

  test('a client is named by hostname, LLDP, cloud profile, vendor, then MAC', () => {
    expect(clientTitle({ hostname: 'desk-pc', profile: { os: 'Windows' }, mac: 'm' })).toBe('desk-pc')
    expect(clientTitle({ lldp: { sysName: 'SEP0001' }, profile: { os: 'Cisco IP Phone' }, mac: 'm' })).toBe('SEP0001')
    expect(clientTitle({ profile: { os: 'HP iLO' }, vendor: 'HP', mac: 'm' })).toBe('HP iLO')
    expect(clientTitle({ vendor: 'Epson', mac: 'm' })).toBe('Epson')
    expect(clientTitle({ mac: 'aa:bb' })).toBe('aa:bb')
    expect(clientTitle({ profile: { os: 'Unclassified' }, vendor: 'Dell', mac: 'm' })).toBe('Dell')
  })

  test('cloud profiling reads as the cloud\'s claim', () => {
    expect(profileText({ os: 'Cisco IP Phone', function: 'VoIP Phone', source: 'Aruba Central' }))
      .toBe('Aruba Central classifies this as Cisco IP Phone (VoIP Phone)')
    expect(profileText({ vendor: 'X', randomMac: true })).toBe('')
  })

  test('freshness says how old and why', () => {
    const now = Date.parse('2026-11-10T12:00:00Z')
    expect(freshnessText({ freshness: 'confirmed', since: '2026-11-10T11:55:00Z' }, now)).toBe('Confirmed 5 min ago')
    expect(freshnessText({ freshness: 'gone', since: '2026-11-10T10:00:00Z', goneReason: 'link-down' }, now)).toBe('Gone 2 h ago: port went down')
    expect(freshnessText({ freshness: 'stale', since: null }, now)).toBe('Stale: never read successfully')
    expect(freshnessText({ freshness: 'unconfirmed', missedReads: 3, since: '2026-11-10T11:00:00Z' }, now)).toBe('Not in the last 3 reads; last seen 1 h ago')
    expect(portKey(' 1/1/4 ')).toBe('1/1/4')
  })
})

describe('readAvailability', () => {
  test('no plan (an older server) changes nothing', () => {
    expect(readAvailability(undefined)).toEqual({ canRead: true, message: null, notes: [] })
  })
  test('a platform without a reader cannot be read, and says notes still work', () => {
    const a = readAvailability({ supported: false, platform: 'meraki', sources: [] }, 'Meraki')
    expect(a.canRead).toBe(false)
    expect(a.message).toMatch(/can't read connected devices from Meraki switches yet/)
  })
  test('two direct transports with the same reason say it once', () => {
    const note = 'no client-table reader for platform "x" yet'
    const a = readAvailability({ supported: true, sources: [{ source: 'device-rest', ready: false, note }, { source: 'ssh', ready: false, note }] })
    expect(a.notes).toEqual([`the switch: ${note}`])
    expect(a.message).toBe(`Connected devices can't be read yet (the switch: ${note}).`)
  })
  test('a source that only lacks its IP or credential is left to the banner', () => {
    const notReady = { source: 'device-rest', ready: false, note: 'needs a linked device credential', missing: ['credential'] }
    expect(readAvailability({ supported: true, sources: [notReady] }))
      .toEqual({ canRead: false, message: "Connected devices can't be read yet.", notes: [] })
    expect(readAvailability({ supported: true, sources: [notReady, { source: 'cloud', ready: true, note: null }] }))
      .toEqual({ canRead: true, message: null, notes: [] })
  })
})

const MISSING = { code: 'missing', missing: ['credential'], at: null, cloudCovers: true, credential: null }
const REJECTED = {
  code: 'rejected', missing: [], at: new Date().toISOString(), cloudCovers: true, credential: { id: 'cred-1', name: 'Switches', deviceCount: 4 }
}

describe('accessProblemBanner', () => {
  const banner = (problem, canEdit = true) => accessProblemBanner(problem, { canEdit })

  test('nothing wrong, or a server that does not say: no banner', () => {
    expect(banner(null)).toBeNull()
    expect(banner(undefined)).toBeNull()
  })
  test('names what is missing', () => {
    expect(banner(MISSING)).toMatchObject({
      type: 'info', title: 'No device credential linked', actions: [{ action: 'edit-device', label: 'Link credential' }]
    })
    expect(banner({ ...MISSING, missing: ['ip'] })).toMatchObject({ title: 'This switch has no IP address', actions: [{ label: 'Edit device' }] })
    expect(banner({ ...MISSING, missing: ['ip', 'credential'] }).title).toBe('This switch has no IP address and no device credential')
  })
  test('red when nothing reads the switch; says when the cloud still does', () => {
    expect(banner(MISSING).lines.join(' ')).toContain('come from its cloud only')
    const alone = banner({ ...MISSING, cloudCovers: false })
    expect(alone.type).toBe('error')
    expect(alone.lines.join(' ')).not.toContain('cloud')
  })
  test('a refused credential is named, with how many other devices share it', () => {
    const b = banner(REJECTED)
    expect(b).toMatchObject({ type: 'warning', title: 'The switch rejected its device credential' })
    expect(b.lines.join(' ')).toMatch(/refused the username or password.*Linked credential: Switches, also used by 3 other devices/)
    expect(b.actions.map((a) => a.action)).toEqual(['edit-credential', 'edit-device'])
    expect(banner({ ...REJECTED, code: 'enable-refused' }).title).toContain('enable secret')
    expect(banner({ ...REJECTED, code: 'incomplete' }).title).toContain('incomplete')
    expect(banner({ ...REJECTED, credential: { id: 'c', name: 'X', deviceCount: 1 } }).lines.join(' ')).not.toContain('also used')
  })
  test('a viewer is told who can fix it, without buttons', () => {
    for (const problem of [MISSING, REJECTED]) {
      expect(banner(problem, false).actions).toEqual([])
      expect(banner(problem, false).lines.join(' ')).toContain('Ask an operator or admin')
    }
  })
})

describe('poeChip', () => {
  test('a powered port shows its draw and class; a fault is an error; anything else is no chip', () => {
    expect(poeChip({ status: 'delivering', pdClass: '3', powerW: 5.94 })).toMatchObject({
      label: 'PoE 5.9 W', color: 'success', title: 'The switch is powering the connected device, 5.9 W, class 3'
    })
    expect(poeChip({ status: 'delivering', pdClass: null, powerW: null })).toMatchObject({ label: 'PoE' })
    expect(poeChip({ status: 'fault' })).toMatchObject({ label: 'PoE fault', color: 'error' })
    expect(poeChip({ status: 'searching' })).toBeNull()
    expect(poeChip(null)).toBeNull()
  })
})

describe('stpChip and cloudAlarmChips', () => {
  test('an inconsistent port is an error naming the guard; a healthy backup path is info; else nothing', () => {
    expect(stpChip({ state: 'blocking', role: 'Alternate', inconsistent: ['Root Guard'], instances: ['mstp,0'] })).toMatchObject({
      label: 'Blocked by STP: Root Guard', color: 'error'
    })
    expect(stpChip({ state: 'blocking', role: 'Alternate', inconsistent: [], instances: ['mstp,0'] })).toMatchObject({
      label: 'STP backup path', color: 'info'
    })
    expect(stpChip(null)).toBeNull()
  })

  test('a platform that reports no role still gets a plain backup-path note', () => {
    const chip = stpChip({ state: 'blocking', role: null, inconsistent: [], instances: [] })
    expect(chip).toMatchObject({ label: 'STP backup path', color: 'info' })
    expect(chip.title).not.toMatch(/role|unknown/)
  })

  test('every reason the backend names has an explanation (parity with ports/stp.js)', () => {
    const { INCONSISTENT_LABELS } = require('../../../backend/src/services/ports/stp.js')
    for (const label of Object.values(INCONSISTENT_LABELS)) expect(STP_REASONS[label]).toBeTruthy()
  })

  test('cloud alarms on a port take their severity color and the provider in the title', () => {
    const [chip] = cloudAlarmChips([{
      id: 'a1', name: 'Inconsistent STP Port', severity: 'warning', provider: 'aruba_central', summary: 'port 1/1/25 is blocked'
    }])
    expect(chip).toMatchObject({ id: 'a1', label: 'Inconsistent STP Port', color: 'warning' })
    expect(chip.title).toMatch(/Central: port 1\/1\/25 is blocked/)
    expect(cloudAlarmChips(undefined)).toEqual([])
  })
})

describe('collection settings helpers', () => {
  test('collectionOffText says where collection was turned off, and nothing while on', () => {
    expect(collectionOffText(undefined)).toBeNull()
    expect(collectionOffText({ enabled: true, reason: null })).toBeNull()
    expect(collectionOffText({ enabled: false, reason: 'settings' })).toMatch(/turned off in Settings/)
    expect(collectionOffText({ enabled: false, reason: 'server' })).toMatch(/turned off on the server/)
  })
  test('intervalItemsFor stays inside the limits and always offers the saved value', () => {
    const items = intervalItemsFor(1800000, { minIntervalMs: 300000, maxIntervalMs: 86400000 })
    expect(items[0]).toEqual({ value: 300000, title: '5 minutes' })
    expect(items.at(-1)).toEqual({ value: 86400000, title: '24 hours' })
    expect(items.find((i) => i.value === 3600000).title).toBe('1 hour')
    expect(intervalItemsFor(2700000).map((i) => i.value)).toContain(2700000)
  })
})

const client = (over = {}) => ({
  id: 'c1', mac: 'aa:00:00:00:00:01', state: 'present', freshness: 'confirmed', since: new Date().toISOString(),
  firstSeen: new Date().toISOString(), sources: ['mac-table'], profile: null, ...over
})
const port = (over = {}) => ({
  port: '1/1/4', label: '1/1/4', description: null, linkUp: true, macCount: 1, uplink: false, ap: null,
  kind: { kind: 'new', source: 'derived', reason: '' }, note: null, expected: null, clients: [], goneCount: 0, neighbors: [], vlan: null, ...over
})
const VIEW = {
  device: { id: 'd1', name: 'Sw-Studio' },
  reads: [{ source: 'device-rest', readAt: new Date().toISOString(), lastSuccessAt: new Date().toISOString(), error: null }],
  ports: [
    port({
      description: 'IP Phone + USB-C dock',
      note: { label: 'Desk 3', location: 'Studio', kind: 'auto' },
      clients: [client({ profile: { os: 'Cisco IP Phone', source: 'Aruba Central' } }), client({ id: 'c2', hostname: 'dock-pc' })]
    }),
    port({ port: '1/1/13', label: '1/1/13', uplink: true, macCount: 56, kind: { kind: 'uplink', source: 'derived' } }),
    port({ port: '1/1/9', label: '1/1/9', linkUp: false, kind: { kind: 'idle', source: 'derived' } })
  ]
}

function mountPanel(role = 'operator') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  auth.user = { id: 'u1', role }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }] })
  return mount(DevicePortsPanel, {
    props: { device: { id: 'd1', name: 'Sw-Studio', type: 'switch' } },
    global: { plugins: [pinia, createVuetify({ components, directives }), router] }
  })
}

describe('DevicePortsPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    Object.keys(handlers).forEach((k) => delete handlers[k])
  })

  test('lists ports with the user label, the switch description, and clients by their best name', async () => {
    vi.spyOn(portsService, 'getPorts').mockResolvedValue(VIEW)
    const wrapper = mountPanel()
    await flushPromises()

    const text = wrapper.text()
    expect(portsService.getPorts).toHaveBeenCalledWith('d1')
    expect(text).toContain('Desk 3')
    expect(text).toContain('IP Phone + USB-C dock')
    expect(text).toContain('Cisco IP Phone')
    expect(text).toContain('dock-pc')
    expect(text).toContain('56 MACs through this port')
    expect(text).toContain('2 connected devices')
  })

  test('filters to ports with a device, and hides uplinks on request', async () => {
    vi.spyOn(portsService, 'getPorts').mockResolvedValue(VIEW)
    const wrapper = mountPanel()
    await flushPromises()

    wrapper.vm.$.setupState.show = 'connected'
    await flushPromises()
    expect(wrapper.text()).not.toContain('1/1/9')
    wrapper.vm.$.setupState.show = 'all'
    wrapper.vm.$.setupState.showInfra = false
    await flushPromises()
    expect(wrapper.text()).not.toContain('56 MACs')
    expect(wrapper.text()).toContain('1/1/9')
  })

  test('viewers get no Read now and no Add', async () => {
    vi.spyOn(portsService, 'getPorts').mockResolvedValue(VIEW)
    const wrapper = mountPanel('viewer')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Read now')
    expect(wrapper.findAll('button').some((b) => b.text() === 'Add')).toBe(false)
  })

  test('a switch NetHelper has no reader for says so and offers no Read now', async () => {
    vi.spyOn(portsService, 'getPorts').mockResolvedValue({
      ...VIEW, reads: [], ports: [], sources: { supported: false, platform: 'meraki', sources: [] }
    })
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).toContain("can't read connected devices from")
    expect(wrapper.text()).not.toContain('every 30 minutes')
    expect(wrapper.text()).not.toContain('Read now')
  })

  const cloudRead = { source: 'cloud', readAt: new Date().toISOString(), lastSuccessAt: new Date().toISOString(), error: null }
  const switchError = { source: 'device-rest', readAt: new Date().toISOString(), lastSuccessAt: null, error: 'The switch rejected the username or password (HTTP 401)' }
  const ready = [{ source: 'device-rest', ready: true, note: null }, { source: 'cloud', ready: true, note: null }]
  const button = (wrapper, label) => wrapper.findAll('button').find((b) => b.text() === label)

  test('no credential: a banner with the fix, no green Read chip, and a read once it is linked', async () => {
    const missing = { ...VIEW, reads: [cloudRead], accessProblem: MISSING, sources: { supported: true, sources: ready } }
    vi.spyOn(portsService, 'getPorts').mockResolvedValue(missing)
    const read = vi.spyOn(portsService, 'readNow').mockResolvedValue({})
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).toContain('No device credential linked')
    expect(wrapper.text()).toContain('Cloud only')
    expect(wrapper.text()).toContain('Read from its cloud')

    // A change that didn't start from the banner reads nothing.
    await wrapper.setProps({ device: { id: 'd1', name: 'Sw-Studio', type: 'switch', ipAddress: '192.0.2.9' } })
    await flushPromises()
    expect(read).not.toHaveBeenCalled()

    await button(wrapper, 'Link credential').trigger('click')
    expect(wrapper.emitted('edit-device')).toHaveLength(1)
    portsService.getPorts.mockResolvedValue({ ...missing, accessProblem: null })
    await wrapper.setProps({ device: { id: 'd1', name: 'Sw-Studio', type: 'switch', ipAddress: '192.0.2.9', apiCredentialId: 'cred-1' } })
    await flushPromises()
    expect(read).toHaveBeenCalledWith('d1')
    expect(wrapper.text()).not.toContain('No device credential linked')
  })

  test('a rejected credential opens its form; saving it reads again, unless collection is off', async () => {
    const view = { ...VIEW, reads: [cloudRead, switchError], accessProblem: REJECTED, sources: { supported: true, sources: ready } }
    vi.spyOn(portsService, 'getPorts').mockResolvedValue(view)
    const read = vi.spyOn(portsService, 'readNow').mockResolvedValue({})
    const wrapper = mountPanel()
    useSettingsStore().apiCredentials = [{ id: 'cred-1', name: 'Switches', type: 'switch', username: 'nethelper' }]
    await flushPromises()
    expect(wrapper.text()).toContain('The switch rejected its device credential')
    expect(wrapper.text()).not.toContain('HTTP 401')

    await button(wrapper, 'Edit credential').trigger('click')
    await flushPromises()
    const form = wrapper.findComponent(ApiCredentialFormDialog)
    expect(form.props()).toMatchObject({ modelValue: true, credential: { id: 'cred-1' } })
    form.vm.$emit('saved', { id: 'cred-1' })
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(1)

    portsService.getPorts.mockResolvedValue({ ...view, collection: { enabled: false, reason: 'settings' } })
    form.vm.$emit('saved', { id: 'cred-1' })
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(1)
  })

  test('a viewer sees the banner without its buttons', async () => {
    vi.spyOn(portsService, 'getPorts').mockResolvedValue({ ...VIEW, reads: [cloudRead], accessProblem: MISSING })
    const wrapper = mountPanel('viewer')
    await flushPromises()
    expect(wrapper.text()).toContain('Ask an operator or admin to link a device credential')
    expect(button(wrapper, 'Link credential')).toBeUndefined()
  })

  test('a cloud-managed switch with an SSH reader offers the SSH opt-in to operators, and saves it', async () => {
    const sources = { supported: true, platform: 'aos-s', sources: [{ source: 'cloud', ready: true, note: null }], sshOptIn: { available: true, enabled: false } }
    vi.spyOn(portsService, 'getPorts').mockResolvedValue({ ...VIEW, sources })
    const update = vi.spyOn(deviceService, 'updateDevice').mockResolvedValue({ success: true })
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).toContain('Also read its own tables over SSH')
    await wrapper.vm.$.setupState.setSshReads(true)
    expect(update).toHaveBeenCalledWith('d1', { sshClientReads: true })
    expect(portsService.getPorts).toHaveBeenCalledTimes(2)

    const viewer = mountPanel('viewer')
    await flushPromises()
    expect(viewer.text()).not.toContain('Also read its own tables over SSH')
  })

  test('no SSH opt-in where it does not apply', async () => {
    vi.spyOn(portsService, 'getPorts').mockResolvedValue({ ...VIEW, sources: { supported: true, sources: [], sshOptIn: null } })
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).not.toContain('over SSH')
  })

  test('reloads when this switch\'s ports change, not another\'s', async () => {
    vi.useFakeTimers()
    const spy = vi.spyOn(portsService, 'getPorts').mockResolvedValue(VIEW)
    mountPanel()
    await flushPromises()
    handlers['ports:updated']({ deviceId: 'other' })
    vi.advanceTimersByTime(2000)
    expect(spy).toHaveBeenCalledTimes(1)
    handlers['ports:updated']({ deviceId: 'd1' })
    vi.advanceTimersByTime(2000)
    expect(spy).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})
