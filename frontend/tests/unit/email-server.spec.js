// Settings → Notifications → Email server: presets fill the server in, the
// security values match the backend, an unsaved form is what Check sign-in
// checks, a blank password keeps the saved one, and settings from the
// environment are read-only.
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { vi } from 'vitest'
import { createRequire } from 'node:module'

vi.mock('@/services/settings.service', () => ({
  default: {
    getEmailServer: vi.fn(),
    saveEmailServer: vi.fn(),
    deleteEmailServer: vi.fn(),
    verifyEmailServer: vi.fn(),
    sendTestEmail: vi.fn()
  }
}))

const { default: settingsService } = await import('@/services/settings.service')
const { default: EmailServerSettings } = await import('@/components/settings/EmailServerSettings.vue')
const { SECURITY_OPTIONS, EMAIL_PRESETS, presetFor } = await import('@/models/email-server')
const backend = createRequire(import.meta.url)('../../../backend/src/constants/email-server.js')

globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
globalThis.visualViewport ??= Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0, scale: 1 })

const SAVED = {
  source: 'settings',
  config: { host: 'smtp.gmail.com', port: 587, security: 'starttls', username: 'me@gmail.com', password: '***', from: null, sendsFrom: 'me@gmail.com' }
}

const mountCard = async () => {
  const wrapper = mount(EmailServerSettings, {
    global: { plugins: [createVuetify({ components, directives })] },
    attachTo: document.body
  })
  await flushPromises()
  return wrapper
}

describe('email server: the model', () => {
  test('security values match the backend', () => {
    expect(SECURITY_OPTIONS.map((o) => o.value)).toEqual(backend.SECURITY)
    for (const p of Object.values(EMAIL_PRESETS)) expect(backend.SECURITY).toContain(p.security)
  })
  test('a saved host belongs to its preset', () => {
    expect(presetFor('smtp.gmail.com')).toBe('gmail')
    expect(presetFor('smtp.office365.com')).toBe('microsoft365')
    expect(presetFor('mail.lan')).toBe('custom')
  })
})

describe('email server: the card', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  test('nothing set up: a Gmail form, and Check sign-in checks what is typed', async () => {
    settingsService.getEmailServer.mockResolvedValue({ source: null, config: null })
    settingsService.verifyEmailServer.mockResolvedValue({ ok: false, error: 'The mail server refused the login. Gmail takes an app password' })
    const wrapper = await mountCard()
    expect(wrapper.emitted('changed')[0]).toEqual([false])
    expect(wrapper.vm.draft).toMatchObject({ preset: 'gmail', host: 'smtp.gmail.com', port: 587, security: 'starttls' })
    expect(wrapper.text()).toContain('app password')

    Object.assign(wrapper.vm.draft, { username: 'me@gmail.com', password: 'abcd efgh' })
    await wrapper.vm.verify()
    expect(settingsService.verifyEmailServer).toHaveBeenCalledWith({
      host: 'smtp.gmail.com', port: 587, security: 'starttls', username: 'me@gmail.com', password: 'abcd efgh', from: ''
    })
    await flushPromises()
    expect(wrapper.text()).toContain('refused the login')
    wrapper.unmount()
  })

  test('a provider preset fills the server; Other keeps what was typed', async () => {
    settingsService.getEmailServer.mockResolvedValue({ source: null, config: null })
    const wrapper = await mountCard()
    wrapper.vm.draft.preset = 'microsoft365'
    wrapper.vm.applyPreset('microsoft365')
    expect(wrapper.vm.draft.host).toBe('smtp.office365.com')
    wrapper.vm.applyPreset('custom')
    expect(wrapper.vm.draft.host).toBe('smtp.office365.com')
    wrapper.unmount()
  })

  test('editing a saved server without retyping the password sends it blank (kept)', async () => {
    settingsService.getEmailServer.mockResolvedValue(SAVED)
    settingsService.saveEmailServer.mockResolvedValue(SAVED)
    const wrapper = await mountCard()
    expect(wrapper.emitted('changed')[0]).toEqual([true])
    expect(wrapper.text()).toContain('me@gmail.com')
    wrapper.vm.edit()
    expect(wrapper.vm.draft).toMatchObject({ preset: 'gmail', password: '', hasPassword: true })
    await flushPromises()
    await wrapper.vm.save()
    expect(settingsService.saveEmailServer).toHaveBeenCalledWith(expect.objectContaining({ password: '', username: 'me@gmail.com' }))
    expect(wrapper.vm.draft).toBeNull()
    wrapper.unmount()
  })

  test('saved and not editing: Check sign-in checks the saved settings', async () => {
    settingsService.getEmailServer.mockResolvedValue(SAVED)
    settingsService.verifyEmailServer.mockResolvedValue({ ok: true, sendsFrom: 'me@gmail.com' })
    const wrapper = await mountCard()
    await wrapper.vm.verify()
    expect(settingsService.verifyEmailServer).toHaveBeenCalledWith(undefined)
    await flushPromises()
    expect(wrapper.text()).toContain('Mail will be sent from me@gmail.com')
    wrapper.unmount()
  })

  test('set by the environment: read-only, still testable', async () => {
    settingsService.getEmailServer.mockResolvedValue({ ...SAVED, source: 'environment' })
    const wrapper = await mountCard()
    expect(wrapper.text()).toContain('Set by the server')
    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('Edit')
    expect(labels).not.toContain('Save')
    expect(labels).toContain('Check sign-in')
    wrapper.unmount()
  })
})
