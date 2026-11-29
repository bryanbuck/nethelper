<template>
  <v-card variant="outlined" class="mb-6" :loading="loading">
    <v-card-title class="d-flex flex-wrap align-center ga-2">
      <v-icon>mdi-email-fast-outline</v-icon>
      <span>Email server</span>
      <v-chip v-if="state" size="small" variant="tonal" :color="stateChip.color">{{ stateChip.label }}</v-chip>
    </v-card-title>
    <v-card-subtitle class="wrap-subtitle">
      The mail server email channels and the automation Email step send through.
    </v-card-subtitle>

    <v-card-text>
      <v-alert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-4">{{ loadError }}</v-alert>

      <!-- Set by the environment: read-only -->
      <template v-if="state?.source === 'environment'">
        <v-alert type="info" variant="tonal" density="compact" class="mb-4">
          Set by the server's environment (<code>SMTP_HOST</code> and the other <code>SMTP_*</code> values), so it
          can't be changed here. To manage it here instead, remove <code>SMTP_HOST</code> from the server's settings
          and restart NetHelper.
        </v-alert>
        <ServerSummary :config="state.config" />
      </template>

      <!-- Saved here, not editing -->
      <template v-else-if="state?.source === 'settings' && !draft">
        <ServerSummary :config="state.config" />
      </template>

      <!-- Nothing yet, or editing -->
      <v-form v-else-if="draft" ref="form" @submit.prevent="save">
        <p v-if="!state?.source" class="text-body-2 mb-4">
          Email isn't set up yet. Pick your mail provider and sign in with the account NetHelper should send from.
        </p>
        <v-select
          v-model="draft.preset"
          :items="PRESET_ITEMS"
          label="Mail provider"
          variant="outlined"
          density="compact"
          @update:model-value="applyPreset"
        />
        <v-alert type="info" variant="tonal" density="compact" class="mb-4">
          {{ preset.hint }}
          <div v-if="preset.link" class="mt-1">
            <a :href="preset.link.href" target="_blank" rel="noopener noreferrer">{{ preset.link.label }}</a>
            <v-icon size="x-small" class="ml-1">mdi-open-in-new</v-icon>
          </div>
        </v-alert>

        <div class="d-flex flex-wrap ga-2">
          <v-text-field
            v-model="draft.host"
            class="host-field"
            label="Mail server (SMTP host)"
            placeholder="smtp.example.com"
            variant="outlined"
            density="compact"
            :rules="[(v) => !!v?.trim() || 'The host is required']"
          />
          <v-text-field
            v-model.number="draft.port"
            class="port-field"
            label="Port"
            type="number"
            variant="outlined"
            density="compact"
            :rules="[(v) => (Number.isInteger(Number(v)) && v >= 1 && v <= 65535) || '1 to 65535']"
          />
        </div>
        <v-select
          v-model="draft.security"
          :items="SECURITY_OPTIONS"
          item-title="title"
          item-value="value"
          label="Security"
          variant="outlined"
          density="compact"
        >
          <template #item="{ props: itemProps, item }">
            <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" />
          </template>
        </v-select>
        <v-text-field
          v-model="draft.username"
          :label="preset.usernameLabel"
          variant="outlined"
          density="compact"
          autocomplete="off"
          :hint="draft.preset === 'custom' ? 'Optional' : ''"
          persistent-hint
          class="mb-2"
        />
        <v-text-field
          v-model="draft.password"
          :label="preset.passwordLabel"
          :type="showPassword ? 'text' : 'password'"
          :append-inner-icon="showPassword ? 'mdi-eye-off' : 'mdi-eye'"
          :placeholder="draft.hasPassword ? 'Saved (leave blank to keep it)' : ''"
          :persistent-placeholder="draft.hasPassword"
          :disabled="!draft.username?.trim()"
          variant="outlined"
          density="compact"
          autocomplete="new-password"
          @click:append-inner="showPassword = !showPassword"
        />
        <v-text-field
          v-model="draft.from"
          label="Send from (optional)"
          :placeholder="draft.username?.includes('@') ? draft.username : 'nethelper@example.com'"
          persistent-placeholder
          hint="Leave empty to send from the sign-in address. Many providers allow only that one."
          persistent-hint
          variant="outlined"
          density="compact"
        />
      </v-form>

      <!-- Check it -->
      <template v-if="state?.source || draft">
        <v-divider class="my-4" />
        <div class="d-flex flex-wrap align-center ga-2">
          <v-btn variant="tonal" prepend-icon="mdi-connection" :loading="busy === 'verify'" :disabled="!!busy" @click="verify">
            Check sign-in
          </v-btn>
          <v-text-field
            v-model="testTo"
            class="test-to"
            label="Send a test to"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-btn variant="tonal" prepend-icon="mdi-send" :loading="busy === 'test'" :disabled="!!busy || !testTo?.trim()" @click="sendTest">
            Send test
          </v-btn>
        </div>
        <v-alert
          v-if="result"
          :type="result.ok ? 'success' : 'error'"
          variant="tonal"
          density="compact"
          class="mt-4"
          closable
          @click:close="result = null"
        >
          {{ result.text }}
        </v-alert>
      </template>
    </v-card-text>

    <v-card-actions v-if="state && state.source !== 'environment'" class="flex-wrap">
      <template v-if="draft">
        <v-btn color="primary" variant="flat" :loading="busy === 'save'" :disabled="!!busy" @click="save">Save</v-btn>
        <v-btn v-if="state.source" variant="text" :disabled="!!busy" @click="cancel">Cancel</v-btn>
      </template>
      <template v-else>
        <v-btn variant="tonal" prepend-icon="mdi-pencil" @click="edit">Edit</v-btn>
        <v-spacer />
        <v-btn variant="text" color="error" prepend-icon="mdi-delete" :loading="busy === 'remove'" @click="confirmRemove = true">Remove</v-btn>
      </template>
    </v-card-actions>

    <v-dialog v-model="confirmRemove" max-width="440">
      <v-card>
        <v-card-title>Remove the email server?</v-card-title>
        <v-card-text>Email channels and automation Email steps will fail until a mail server is set up again.</v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="confirmRemove = false">Cancel</v-btn>
          <v-btn color="error" variant="flat" @click="remove">Remove</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-card>
</template>

<script setup>
import { ref, computed, onMounted, h } from 'vue'
import settingsService from '@/services/settings.service'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { EMAIL_PRESETS, PRESET_ITEMS, SECURITY_OPTIONS, presetFor, securityLabel } from '@/models/email-server'

const emit = defineEmits(['changed'])
const auth = useAuthStore()
const notifications = useNotificationsStore()

const state = ref(null)
const loading = ref(false)
const loadError = ref('')
const draft = ref(null)
const form = ref(null)
const busy = ref('')
const result = ref(null)
const showPassword = ref(false)
const confirmRemove = ref(false)
const testTo = ref(auth.user?.email || '')

const preset = computed(() => EMAIL_PRESETS[draft.value?.preset] || EMAIL_PRESETS.custom)
const stateChip = computed(() => {
  if (state.value?.source === 'environment') return { label: 'Set by the server', color: 'info' }
  if (state.value?.source === 'settings') return { label: 'Set up', color: 'success' }
  return { label: 'Not set up', color: 'warning' }
})

// One line per value, read-only
const ServerSummary = (props) => {
  const c = props.config || {}
  const rows = [
    ['Mail server', `${c.host}:${c.port}`],
    ['Security', securityLabel(c.security)],
    ['Signs in as', c.username || 'No login (relay)'],
    ['Sends from', c.sendsFrom]
  ]
  return h('dl', { class: 'server-summary text-body-2' }, rows.flatMap(([k, v]) => [
    h('dt', { class: 'text-medium-emphasis' }, k),
    h('dd', v)
  ]))
}
ServerSummary.props = ['config']

const emptyDraft = () => ({ preset: 'gmail', ...pick(EMAIL_PRESETS.gmail), username: '', password: '', from: '', hasPassword: false })
const pick = (p) => ({ host: p.host, port: p.port, security: p.security })

function setState(next) {
  state.value = next
  emit('changed', Boolean(next?.source))
  if (!next?.source) draft.value = emptyDraft()
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    setState(await settingsService.getEmailServer())
  } catch (error) {
    loadError.value = error.userMessage || error.message || 'Could not load the email server settings'
  } finally {
    loading.value = false
  }
}

function applyPreset(value) {
  const p = EMAIL_PRESETS[value]
  if (!p) return
  // Custom keeps what was typed; a provider fills in its server
  if (value !== 'custom') Object.assign(draft.value, pick(p))
}

function edit() {
  const c = state.value.config
  draft.value = {
    preset: presetFor(c.host),
    host: c.host,
    port: c.port,
    security: c.security,
    username: c.username || '',
    password: '',
    from: c.from || '',
    hasPassword: c.password === '***'
  }
  result.value = null
}

function cancel() {
  draft.value = null
  result.value = null
}

const fieldsOf = (d) => ({
  host: d.host?.trim(),
  port: Number(d.port),
  security: d.security,
  username: d.username?.trim() || '',
  password: d.password || '',
  from: d.from?.trim() || ''
})

async function save() {
  const { valid } = await form.value.validate()
  if (!valid) return
  busy.value = 'save'
  try {
    const next = await settingsService.saveEmailServer(fieldsOf(draft.value))
    draft.value = null
    setState(next)
    notifications.showSuccess('Email server saved')
  } catch (error) {
    result.value = { ok: false, text: error.userMessage || error.message }
  } finally {
    busy.value = ''
  }
}

async function remove() {
  confirmRemove.value = false
  busy.value = 'remove'
  try {
    setState(await settingsService.deleteEmailServer())
    result.value = null
    notifications.showSuccess('Email server removed')
  } catch (error) {
    notifications.showError(error.userMessage || error.message)
  } finally {
    busy.value = ''
  }
}

// Checks the form's unsaved values while editing, else what is saved
const checkedFields = () => (draft.value && state.value?.source !== 'environment' ? fieldsOf(draft.value) : undefined)

async function verify() {
  if (draft.value && !(await form.value?.validate())?.valid) return
  busy.value = 'verify'
  try {
    const r = await settingsService.verifyEmailServer(checkedFields())
    result.value = r.ok
      ? { ok: true, text: `Signed in to the mail server. Mail will be sent from ${r.sendsFrom}.${draft.value ? ' Save to use these settings.' : ''}` }
      : { ok: false, text: r.error }
  } catch (error) {
    result.value = { ok: false, text: error.userMessage || error.message }
  } finally {
    busy.value = ''
  }
}

async function sendTest() {
  if (draft.value && !(await form.value?.validate())?.valid) return
  busy.value = 'test'
  try {
    const r = await settingsService.sendTestEmail(testTo.value.trim(), checkedFields())
    result.value = r.ok
      ? { ok: true, text: `The mail server accepted the test for ${testTo.value.trim()}. If it doesn't arrive in a few minutes, look in spam.${draft.value ? ' Save to use these settings.' : ''}` }
      : { ok: false, text: r.error }
  } catch (error) {
    result.value = { ok: false, text: error.userMessage || error.message }
  } finally {
    busy.value = ''
  }
}

onMounted(load)
</script>

<style scoped>
.host-field { flex: 1 1 240px; }
.port-field { flex: 0 0 110px; }
.test-to { flex: 1 1 220px; max-width: 320px; }
.server-summary {
  display: grid;
  grid-template-columns: max-content 1fr;
  column-gap: 16px;
  row-gap: 4px;
  margin: 0;
}
.server-summary :deep(dd) { margin: 0; word-break: break-all; }
@media (max-width: 599.98px) {
  .port-field { flex: 1 1 100px; }
  .test-to { max-width: none; }
}
</style>
