// Settings → MCP Access: the data classes match the backend, the model's
// helpers, and the card (a new token is shown once; a viewer can't pick the
// config class or a higher role).
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { vi } from 'vitest'
import { createRequire } from 'node:module'

vi.mock('@/services/apiTokens.service', () => ({
  default: { list: vi.fn(), listAll: vi.fn(), create: vi.fn(), setDataClasses: vi.fn(), revoke: vi.fn() }
}))
vi.mock('@/services/monitoring.service', () => ({
  default: { get: vi.fn(), save: vi.fn() }
}))
vi.mock('@/services/device.service', () => ({
  default: { getDeviceGroups: vi.fn().mockResolvedValue([{ id: 'g1', name: 'Core' }]) }
}))

const { default: apiTokenService } = await import('@/services/apiTokens.service')
const { default: monitoringService } = await import('@/services/monitoring.service')
const { default: ApiTokenSettings } = await import('@/components/settings/ApiTokenSettings.vue')
const { useAuthStore } = await import('@/stores/auth')
const model = await import('@/models/api-tokens')
const backend = createRequire(import.meta.url)('../../../backend/src/constants/ai.js')

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

describe('api tokens: the model', () => {
  test('matches backend constants/ai.js', () => {
    expect(model.DATA_CLASSES.map((c) => c.value)).toEqual(backend.DATA_CLASSES)
    expect(model.SELF_SERVICE_DATA_CLASSES).toEqual(backend.SELF_SERVICE_DATA_CLASSES)
    expect(model.CONFIG_ROLES).toEqual(backend.CONFIG_ROLES)
    expect(model.DEFAULT_EXPIRY_DAYS).toBe(backend.API_TOKEN.DEFAULT_EXPIRY_DAYS)
    expect(model.MAX_NAME_LENGTH).toBe(backend.API_TOKEN.MAX_NAME_LENGTH)
    for (const o of model.EXPIRY_OPTIONS) expect(o.value).toBeLessThanOrEqual(backend.API_TOKEN.MAX_EXPIRY_DAYS)
    expect(model.EXPIRY_OPTIONS.map((o) => o.value)).toContain(model.DEFAULT_EXPIRY_DAYS)
  })

  test('roles up to the creator\'s own', () => {
    expect(model.rolesUpTo('viewer').map((r) => r.value)).toEqual(['viewer'])
    expect(model.rolesUpTo('admin').map((r) => r.value)).toEqual(['admin', 'operator', 'viewer'])
  })

  test('config has no effect below operator, by the token\'s or the owner\'s role', () => {
    expect(model.inactiveClasses({ role: 'viewer', dataClasses: ['inventory', 'config'] }, 'admin')).toEqual(['config'])
    expect(model.inactiveClasses({ role: 'admin', dataClasses: ['config'] }, 'viewer')).toEqual(['config'])
    expect(model.inactiveClasses({ role: 'operator', dataClasses: ['config'] }, 'admin')).toEqual([])
  })

  test('expiry text', () => {
    const now = Date.parse('2026-12-10T00:00:00Z')
    expect(model.expiryInfo({ expiresAt: '2026-12-09T00:00:00Z' }, now)).toEqual({ text: 'Expired', color: 'error' })
    expect(model.expiryInfo({ expiresAt: '2026-12-13T00:00:00Z' }, now)).toEqual({ text: 'in 3 days', color: 'warning' })
    expect(model.expiryInfo({ expiresAt: '2027-03-10T00:00:00Z' }, now).color).toBeUndefined()
  })
})

describe('api tokens: the card', () => {
  const mountCard = async (role) => {
    setActivePinia(createPinia())
    useAuthStore().user = { id: 'u1', name: 'Me', email: 'me@example.com', role }
    const wrapper = mount(ApiTokenSettings, {
      global: { plugins: [createVuetify({ components, directives })] },
      attachTo: document.body
    })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => {
    vi.clearAllMocks()
    apiTokenService.list.mockResolvedValue([])
    apiTokenService.listAll.mockResolvedValue([])
    monitoringService.get.mockResolvedValue({ metricsEnabled: true, metricsAvailable: true, metricsActive: true, deviceLinks: [] })
  })

  test('a viewer gets their own role and no config class; no admin list', async () => {
    const wrapper = await mountCard('viewer')
    expect(apiTokenService.listAll).not.toHaveBeenCalled()
    expect(wrapper.vm.roleOptions.map((r) => r.value)).toEqual(['viewer'])
    expect(wrapper.vm.creatableClasses.map((c) => c.value)).toEqual(['inventory', 'metrics', 'network', 'identity'])
    expect(wrapper.text()).not.toContain('All tokens')
    wrapper.unmount()
  })

  test('while metrics export is off, the metrics class is not offered (admins get a link to turn it on)', async () => {
    monitoringService.get.mockResolvedValue({ metricsEnabled: false, metricsAvailable: true, metricsActive: false, deviceLinks: [] })
    const viewer = await mountCard('viewer')
    expect(viewer.vm.creatableClasses.map((c) => c.value)).toEqual(['inventory', 'network', 'identity'])
    viewer.unmount()
    const admin = await mountCard('admin')
    expect(admin.vm.creatableClasses.map((c) => c.value)).not.toContain('metrics')
    // A token that already has the class keeps it in the admin's dialog.
    admin.vm.classesTarget = { id: 't1', name: 'Old', dataClasses: ['metrics'] }
    expect(admin.vm.grantableClasses.map((c) => c.value)).toContain('metrics')
    admin.vm.classesTarget = { id: 't2', name: 'Other', dataClasses: ['inventory'] }
    expect(admin.vm.grantableClasses.map((c) => c.value)).not.toContain('metrics')
    admin.unmount()
  })

  test('create sends the form and shows the token once', async () => {
    apiTokenService.create.mockResolvedValue({ id: 't1', name: 'Laptop', token: 'nh_secretvalue', dataClasses: ['inventory', 'network'] })
    const wrapper = await mountCard('admin')
    expect(apiTokenService.listAll).toHaveBeenCalled()
    expect(wrapper.vm.creatableClasses.map((c) => c.value)).toContain('config')
    wrapper.vm.openCreate()
    await flushPromises()
    Object.assign(wrapper.vm.form, { name: ' Laptop ', scope: 'groups', groupIds: ['g1'] })
    await flushPromises()
    await wrapper.vm.create()
    await flushPromises()
    expect(apiTokenService.create).toHaveBeenCalledWith({
      name: 'Laptop', role: 'admin', expiresInDays: 90, dataClasses: ['inventory', 'network'], deviceScope: { groupIds: ['g1'] }
    })
    expect(wrapper.vm.created.token).toBe('nh_secretvalue')
    // The dialog offers ready-made setup for the token, against this origin's /mcp.
    expect(wrapper.vm.endpoint).toBe(`${window.location.origin}/mcp`)
    expect(wrapper.vm.setup[0].text).toContain('Bearer nh_secretvalue')
    // No metrics class: no scrape setup.
    expect(wrapper.vm.scrapeSetup).toEqual([])
    expect(apiTokenService.list).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  test('a metrics-only token gets scrape setup and no MCP setup', async () => {
    apiTokenService.create.mockResolvedValue({ id: 't2', name: 'Prometheus', token: 'nh_scrape', dataClasses: ['metrics'] })
    const wrapper = await mountCard('viewer')
    wrapper.vm.openCreate()
    await flushPromises()
    Object.assign(wrapper.vm.form, { name: 'Prometheus', dataClasses: ['metrics'] })
    await flushPromises()
    await wrapper.vm.create()
    await flushPromises()
    expect(apiTokenService.create).toHaveBeenCalledWith(expect.objectContaining({ dataClasses: ['metrics'] }))
    expect(wrapper.vm.setup).toEqual([])
    expect(wrapper.vm.scrapeEndpoint).toBe(`${window.location.origin}/metrics`)
    expect(wrapper.vm.scrapeSetup.map((s) => s.key)).toEqual(['prometheus', 'zabbix', 'curl'])
    wrapper.unmount()
  })
})

describe('metrics setup snippets', () => {
  it('opensMcp: metrics alone opens no MCP tool', async () => {
    const { opensMcp } = await import('@/models/api-tokens')
    expect(opensMcp(['metrics'])).toBe(false)
    expect(opensMcp(['metrics', 'inventory'])).toBe(true)
    expect(opensMcp(undefined)).toBe(false)
  })

  it('puts the scheme, host and token into the Prometheus, Zabbix and curl snippets', async () => {
    const { metricsEndpoint, metricsSetup } = await import('@/models/api-tokens')
    const endpoint = metricsEndpoint('http://nethelper.lan:8080/')
    expect(endpoint).toBe('http://nethelper.lan:8080/metrics')
    const [prometheus, zabbix, curl] = metricsSetup(endpoint, 'nh_TOKEN')
    expect(prometheus.text).toContain('    scheme: http\n')
    expect(prometheus.text).toContain('      credentials: nh_TOKEN')
    expect(prometheus.text).toContain("      - targets: ['nethelper.lan:8080']")
    expect(zabbix.text).toContain('URL: http://nethelper.lan:8080/metrics')
    expect(zabbix.text).toContain('Authorization = Bearer nh_TOKEN')
    expect(curl.text).toBe('curl -H "Authorization: Bearer nh_TOKEN" http://nethelper.lan:8080/metrics')
  })
})

describe('MCP setup snippets', () => {
  it('builds the endpoint from the origin and puts the token in each snippet', async () => {
    const { mcpEndpoint, mcpSetup } = await import('@/models/api-tokens')
    const endpoint = mcpEndpoint('https://nethelper.example.com/')
    expect(endpoint).toBe('https://nethelper.example.com/mcp')
    const setup = mcpSetup(endpoint, 'nh_TOKEN')
    expect(setup.map((s) => s.key)).toEqual(['claude-code', 'claude-desktop', 'other'])
    expect(setup[0].text).toBe('claude mcp add --transport http nethelper https://nethelper.example.com/mcp --header "Authorization: Bearer nh_TOKEN"')
    const desktop = JSON.parse(setup[1].text).mcpServers.nethelper
    expect(desktop.args).toEqual(['mcp-remote', endpoint, '--header', 'Authorization:${AUTH_HEADER}'])
    expect(desktop.env.AUTH_HEADER).toBe('Bearer nh_TOKEN')
  })
})
