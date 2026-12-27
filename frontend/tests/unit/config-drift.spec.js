// Config drift: how states read, the Drift tab, its dialogs and the device card.
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { vi } from 'vitest'
import backupService from '@/services/backup.service'
import { useAuthStore } from '@/stores/auth'
import { acceptable, driftState, driftText, filterDrift, skippedText } from '@/models/config-drift'
import { alertLink } from '@/models/alerts'
import { activityInfo } from '@/models/activity'
import ConfigDiffViewer from '@/components/backups/ConfigDiffViewer.vue'

vi.mock('@/composables/useWebSocket', () => ({ useWebSocket: () => ({ on: vi.fn(), off: vi.fn() }) }))
const { default: DriftPanel } = await import('@/components/backups/DriftPanel.vue')
const { default: DeviceDriftCard } = await import('@/components/devices/DeviceDriftCard.vue')

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const at = '2026-12-20T02:00:00Z'
const later = '2026-12-22T02:00:00Z'
const baseline = { id: 'bl1', backupId: 'b1', backupAt: at, kind: 'cli', note: 'After the audit', acceptedAt: at, acceptedByName: 'Ana' }
const last = { state: 'matches', backupId: 'b2', backupAt: later, checkedAt: later, driftSince: null, linesAdded: null, linesRemoved: null, skipped: null }
const row = (id, name, extra) => ({
  device: { id, name, model: '6300', location: null }, state: 'no-baseline', reason: null, obstacle: null, baseline: null, last: null,
  newestBackup: { id: `${id}-new`, createdAt: later, warning: null }, ...extra
})
const drifted = row('d1', 'Sw-Studio', {
  state: 'drifted', reason: null, baseline, last: { ...last, state: 'drifted', driftSince: later, linesAdded: 1, linesRemoved: 3 }
})
const matching = row('d2', 'Sw-Core', { state: 'matches', reason: null, baseline: { ...baseline, id: 'bl2', backupId: 'd2-new' }, last })
const fresh = row('d3', 'Sw-New')
const never = row('d4', 'Sw-Never', { reason: 'no-backup', obstacle: 'No credential linked', newestBackup: null })
const rows = [drifted, matching, fresh, never]

describe('how it reads', () => {
  test('every state says why', () => {
    expect(driftText(drifted)).toBe(`1 line added, 3 removed, since ${new Date(later).toLocaleDateString()}`)
    expect(driftText({ ...drifted, last: { ...drifted.last, linesAdded: null } })).toContain('Too many lines to count')
    expect(driftText(matching)).toContain('matches')
    expect(driftText(fresh)).toBe('')
    expect(driftState(fresh.state).title).toBe('No baseline')
    expect(driftText(never)).toBe('No credential linked')
    expect(driftText({ ...drifted, state: 'unknown', reason: 'old' })).toContain('it differed')
    expect(driftText({ ...matching, state: 'unknown', reason: 'not-compared', last: null })).toBe('Not compared yet')
  })

  test('a newer backup that was not compared is named', () => {
    expect(skippedText(drifted)).toBeNull()
    expect(skippedText({ ...drifted, last: { ...last, skipped: 'kind-missing' } })).toContain('no CLI copy')
  })

  test('what can be accepted, and the filter', () => {
    expect(rows.map((r) => acceptable(r)?.id ?? null)).toEqual(['d1-new', null, 'd3-new', null])
    expect(filterDrift(rows, { state: 'no-baseline' }).map((r) => r.device.name)).toEqual(['Sw-New', 'Sw-Never'])
    expect(filterDrift(rows, { search: ' AUDIT ' })).toHaveLength(2)
    expect(filterDrift([fresh, matching, { ...matching, state: 'unknown', reason: 'old' }, drifted]).map((r) => r.state)).toEqual(['drifted', 'unknown', 'matches', 'no-baseline'])
  })

  test('its alert and an accepted baseline lead to the Drift tab', () => {
    const to = { path: '/devices/backups', query: { tab: 'drift', device: 'd1' } }
    expect(alertLink({ rule: 'config.drifted', deviceId: 'd1' })).toEqual(to)
    expect(activityInfo({ kind: 'baseline', deviceId: 'd1', device: { id: 'd1' }, acceptedBy: 'Ana', backupAt: at, note: 'ok' }))
      .toMatchObject({ label: 'Baseline accepted by Ana', link: to })
  })
})

test('the diff shows a removed line that starts with dashes, not the file header', () => {
  const wrapper = mount(ConfigDiffViewer, {
    props: { patch: '===\n--- a\n+++ b\n@@ -1,2 +1,1 @@\n x\n------BEGIN CERTIFICATE-----\n', deletions: 1 },
    global: { plugins: [createVuetify({ components, directives })] }
  })
  expect(wrapper.findAll('.diff-content').map((td) => td.text())).toEqual(['@@ -1,2 +1,1 @@', 'x', '-----BEGIN CERTIFICATE-----'])
  expect(wrapper.findAll('.diff-remove')).toHaveLength(1)
})

describe('the pages', () => {
  let wrapper
  const mountAs = async (component, role, props = {}) => {
    useAuthStore().user = { id: 'u1', role }
    wrapper = mount(component, {
      props,
      global: { plugins: [createVuetify({ components, directives })], stubs: { 'router-link': { template: '<a><slot /></a>' } } },
      attachTo: document.body
    })
    await flushPromises()
    return wrapper
  }
  const inPage = (selector) => document.querySelector(selector)
  const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
  const click = async (el) => { el.click(); await flushPromises() }

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
    vi.spyOn(backupService, 'getDrift').mockResolvedValue({ devices: rows, counts: { drifted: 1, unknown: 0, matches: 1, 'no-baseline': 2 }, leftOut: 1 })
    vi.spyOn(backupService, 'getDeviceDrift').mockResolvedValue({ applicable: true, ...drifted, history: [{ ...baseline, replacedAt: null }] })
    vi.spyOn(backupService, 'getDriftDiff').mockResolvedValue({
      patch: '--- a\n+++ b\n@@ -1 +1 @@\n-old line\n+new line\n', additions: 1, deletions: 1, identical: false, tooLarge: false
    })
  })
  afterEach(() => {
    wrapper?.unmount()
    document.body.innerHTML = ''
  })

  test('the tab lists devices, filters by state and says what is left out', async () => {
    await mountAs(DriftPanel, 'operator')
    expect(wrapper.text()).toContain('Sw-Studio')
    expect(wrapper.text()).toContain('1 device left out')
    await wrapper.find('[data-state="drifted"]').trigger('click')
    expect(wrapper.emitted('update:stateFilter')).toEqual([['drifted']])
    await wrapper.setProps({ stateFilter: 'drifted' })
    expect(wrapper.text()).not.toContain('Sw-Core')
  })

  test('a link opens the device: the diff, and accepting the backup shown in it', async () => {
    const accept = vi.spyOn(backupService, 'acceptBaseline').mockResolvedValue({ applicable: true, ...matching, history: [] })
    await mountAs(DriftPanel, 'operator', { deviceId: 'd1' })
    expect(document.body.textContent).toContain('new line')
    await click(inPage('[data-test="offer"]'))
    await click(inPage('[data-test="accept"]'))
    // Not the newest backup (d1-new): the one compared.
    expect(accept).toHaveBeenCalledWith('b2', '')
    expect(backupService.getDrift).toHaveBeenCalledTimes(2)
  })

  test('a viewer sees the state, never the lines or the actions', async () => {
    await mountAs(DriftPanel, 'viewer', { deviceId: 'd1' })
    expect(document.body.textContent).toContain('Operators and admins can see which lines differ.')
    expect(backupService.getDriftDiff).not.toHaveBeenCalled()
    expect(inPage('[data-test="offer"]')).toBeNull()
    expect(inPage('[data-test="remove"]')).toBeNull()
    expect(button('Set baseline')).toBeUndefined()
  })

  test('removing asks first', async () => {
    const remove = vi.spyOn(backupService, 'removeBaseline').mockResolvedValue({ applicable: true, ...fresh, history: [] })
    await mountAs(DriftPanel, 'admin', { deviceId: 'd1' })
    await click(inPage('[data-test="remove"]'))
    expect(remove).not.toHaveBeenCalled()
    await click(inPage('[data-test="remove-confirm"]'))
    expect(remove).toHaveBeenCalledWith('d1')
  })

  test('in bulk only devices without a baseline are ticked, and it sends the backups listed', async () => {
    const accept = vi.spyOn(backupService, 'acceptBaselines')
      .mockResolvedValue({ accepted: [], skipped: [{ backupId: 'd3-new', deviceName: 'Sw-New', reason: 'The file of this backup is missing' }] })
    await mountAs(DriftPanel, 'operator')
    await click(button('Set Baselines') || inPage('[aria-label="Set Baselines"]'))
    expect(inPage('[data-test="left"]').textContent).toContain('Sw-Never (No credential linked)')
    expect(inPage('[data-test="left"]').textContent).toContain('Sw-Core (its newest backup is the baseline)')
    await click(inPage('[data-test="accept"]'))
    expect(accept).toHaveBeenCalledWith(['d3-new'], '')
    expect(document.body.textContent).toContain('The file of this backup is missing')
  })

  test('the device card shows only once the device has a baseline', async () => {
    await mountAs(DeviceDriftCard, 'operator', { deviceId: 'd1', canEdit: true })
    expect(wrapper.text()).toContain('Review changes')
    for (const [deviceId, answer] of [['d3', { applicable: true, ...fresh, history: [] }], ['ap1', { applicable: false }]]) {
      backupService.getDeviceDrift.mockResolvedValue(answer)
      await wrapper.setProps({ deviceId })
      await flushPromises()
      expect(wrapper.text()).toBe('')
    }
  })
})
