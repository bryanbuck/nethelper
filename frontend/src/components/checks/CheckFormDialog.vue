<template>
  <!-- Add or edit a service check. Test runs the form as it stands, from the
       NetHelper server, without saving. -->
  <v-dialog
    :model-value="modelValue"
    max-width="680"
    :fullscreen="$vuetify.display.xs"
    persistent
    scrollable
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-card>
      <v-card-title class="d-flex align-center ga-2">
        <v-icon>{{ checkTypeInfo(form.type).icon }}</v-icon>
        <span>{{ check ? `Edit ${check.name}` : 'Add a check' }}</span>
      </v-card-title>

      <v-card-text>
        <v-form ref="formRef" @submit.prevent="save">
          <v-row dense>
            <v-col cols="12" sm="6">
              <v-select
                v-model="form.type"
                :items="types"
                label="What to check"
                variant="outlined"
                :hint="checkTypeInfo(form.type).description"
                persistent-hint
                @update:model-value="onTypeChange"
              >
                <template #item="{ props: itemProps, item }">
                  <v-list-item v-bind="itemProps" :prepend-icon="item.raw.icon" :subtitle="item.raw.subtitle" />
                </template>
              </v-select>
            </v-col>
            <v-col cols="12" sm="6">
              <v-text-field v-model="form.name" label="Name" variant="outlined" :rules="[rules.required]" :placeholder="namePlaceholder" />
            </v-col>
            <!-- From a seed's open ports: other checks worth adding -->
            <v-col v-if="suggestions.length > 1" cols="12">
              <div class="d-flex flex-wrap align-center ga-1">
                <span class="text-caption text-medium-emphasis mr-1">From its open ports:</span>
                <v-chip
                  v-for="s in suggestions"
                  :key="`${s.type}:${s.port}`"
                  size="small"
                  :variant="form.type === s.type && Number(form.port) === s.port ? 'flat' : 'outlined'"
                  :color="form.type === s.type && Number(form.port) === s.port ? 'primary' : undefined"
                  :prepend-icon="checkTypeInfo(s.type).icon"
                  @click="useSuggestion(s)"
                >
                  {{ s.label }}
                </v-chip>
              </div>
            </v-col>

            <v-col cols="12">
              <v-autocomplete
                v-model="form.deviceId"
                :items="deviceItems"
                :loading="devicesLoading"
                label="Watched device (optional)"
                variant="outlined"
                clearable
                hint="Attach it to a watched device to see it on that device's page, or leave it standalone (an external site, a public resolver). Network gear can't have checks for now."
                persistent-hint
                @update:model-value="onDevicePicked"
              />
            </v-col>
            <v-col v-if="form.deviceId" cols="12">
              <v-checkbox
                v-model="useDeviceAddress"
                :label="selectedDevice?.ipAddress ? `Use the device's address (${selectedDevice.ipAddress}; follows it if it changes)` : 'Use the device\'s address (it has none yet)'"
                hide-details
                density="compact"
              />
              <v-checkbox
                v-model="form.decidesStatus"
                label="Use for the device's status"
                :hint="`This check alone decides whether ${selectedDevice?.name || 'the device'} reads online, warning (Degraded) or offline, for a device that doesn't answer ping. Ping is still shown as context. One check per device.`"
                persistent-hint
                density="compact"
              />
            </v-col>

            <v-col v-if="!(form.deviceId && useDeviceAddress)" cols="12" sm="8">
              <v-text-field
                v-model="form.host"
                :label="form.type === 'http' ? 'Host, or paste a URL' : (form.type === 'dns' ? 'DNS server' : 'Host')"
                variant="outlined"
                :rules="[rules.required]"
                placeholder="10.0.0.53 or portal.example.com"
                @blur="splitUrl"
                @keydown.enter.prevent="splitUrl"
              />
            </v-col>
            <v-col cols="12" sm="4">
              <v-text-field
                v-model.number="form.port"
                label="Port"
                type="number"
                variant="outlined"
                :rules="[rules.port]"
                :placeholder="String(defaultPort(form.type, form.params) || '')"
              />
            </v-col>

            <!-- Web page -->
            <template v-if="form.type === 'http'">
              <v-col cols="4" sm="3">
                <v-select v-model="form.params.scheme" :items="HTTP_SCHEMES" label="Scheme" variant="outlined" @update:model-value="onSchemeChange" />
              </v-col>
              <v-col cols="8" sm="9">
                <v-text-field v-model="form.params.path" label="Path" variant="outlined" placeholder="/" />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="form.params.expectStatus"
                  label="Expected status"
                  variant="outlined"
                  hint="A code, a range or a list: 200, 200-399, 200,401"
                  persistent-hint
                />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field v-model="form.params.keyword" label="Page contains (optional)" variant="outlined" hint="Case-sensitive" persistent-hint />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model.number="form.params.maxResponseMs"
                  label="Slow above (ms, optional)"
                  type="number"
                  variant="outlined"
                  hint="Slower answers are Degraded"
                  persistent-hint
                />
              </v-col>
              <v-col cols="12" sm="6">
                <v-checkbox v-model="form.params.followRedirects" label="Follow redirects" density="compact" hide-details />
                <v-checkbox v-model="form.params.ignoreTlsErrors" label="Ignore certificate errors (self-signed)" density="compact" hide-details />
              </v-col>
              <!-- Signing in: the page behind a login, a status API that wants a token -->
              <v-col cols="12" sm="6">
                <v-select
                  v-model="form.params.authType"
                  :items="AUTH_OPTIONS"
                  label="Sign in"
                  variant="outlined"
                  hint="To check the page itself rather than its login prompt"
                  persistent-hint
                />
              </v-col>
              <v-col v-if="form.params.authType === 'basic'" cols="12" sm="6">
                <v-text-field v-model="form.params.authUser" label="User name" variant="outlined" autocomplete="off" :rules="[rules.required]" />
              </v-col>
              <v-col v-if="form.params.authType === 'header'" cols="12" sm="6">
                <v-text-field v-model="form.params.authHeader" label="Header name" variant="outlined" placeholder="X-API-Key" :rules="[rules.required]" />
              </v-col>
            </template>
            <v-col v-if="secretField" cols="12" :sm="form.type === 'radius' ? 8 : 6">
              <v-text-field
                v-model="form.params[secretField.key]"
                :label="secretField.label"
                :type="showSecret ? 'text' : 'password'"
                :append-inner-icon="showSecret ? 'mdi-eye-off' : 'mdi-eye'"
                variant="outlined"
                autocomplete="new-password"
                :rules="[rules.required]"
                :hint="secretField.hint"
                persistent-hint
                @click:append-inner="showSecret = !showSecret"
                @focus="clearMask"
              />
            </v-col>

            <!-- TLS certificate -->
            <template v-if="form.type === 'tls'">
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="form.params.serverName"
                  label="Certificate name (optional)"
                  variant="outlined"
                  hint="Sent as SNI and matched; blank = the host when it is a name"
                  persistent-hint
                />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field v-model.number="form.params.warnDays" label="Warn days before expiry" type="number" variant="outlined" />
              </v-col>
              <v-col cols="12">
                <v-checkbox
                  v-model="form.params.requireTrusted"
                  label="Fail when the certificate isn't trusted by public CAs"
                  hint="Leave off for an internal CA or a self-signed device certificate"
                  persistent-hint
                  density="compact"
                />
              </v-col>
            </template>

            <!-- DNS -->
            <template v-if="form.type === 'dns'">
              <v-col cols="12" sm="6">
                <v-text-field v-model="form.params.name" label="Name to look up" variant="outlined" :rules="[rules.required]" placeholder="portal.example.com" />
              </v-col>
              <v-col cols="5" sm="2">
                <v-select v-model="form.params.recordType" :items="DNS_RECORD_TYPES" label="Type" variant="outlined" />
              </v-col>
              <v-col cols="7" sm="4">
                <v-text-field v-model="form.params.expect" label="Expected answer (optional)" variant="outlined" placeholder="10.0.0.8" />
              </v-col>
            </template>

            <!-- Greeting -->
            <v-col v-if="form.type === 'banner'" cols="12">
              <v-text-field
                v-model="form.params.expect"
                label="Greeting contains (optional)"
                variant="outlined"
                placeholder="220, SSH-2.0, +OK"
                hint="The first line the service sends on connect"
                persistent-hint
              />
            </v-col>

            <!-- NTP -->
            <v-col v-if="form.type === 'ntp'" cols="12" sm="6">
              <v-text-field
                v-model.number="form.params.maxOffsetMs"
                label="Allowed offset (ms)"
                type="number"
                variant="outlined"
                hint="A bigger difference from NetHelper's clock is Degraded"
                persistent-hint
              />
            </v-col>

            <v-col cols="12"><div class="text-subtitle-2 mt-2">Schedule and alerts</div></v-col>
            <v-col cols="12" sm="4">
              <v-select v-model="form.intervalSeconds" :items="intervals" label="Run" variant="outlined" />
            </v-col>
            <v-col cols="6" sm="4">
              <v-text-field v-model.number="form.timeoutSeconds" label="Timeout (s)" type="number" variant="outlined" :rules="[rules.timeout]" />
            </v-col>
            <v-col cols="6" sm="4">
              <v-select v-model="form.failuresToDown" :items="failureOptions" label="Down after" variant="outlined" />
            </v-col>
            <v-col cols="12" sm="6">
              <v-switch v-model="form.alertWhenFailing" color="primary" label="Alert when it fails" density="compact" hide-details />
            </v-col>
            <v-col cols="12" sm="6">
              <v-select
                v-model="delay"
                :items="ALERT_DELAY_OPTIONS"
                label="Alert delay"
                variant="outlined"
                density="compact"
                :disabled="!form.alertWhenFailing"
                hide-details
              >
                <template #item="{ props: itemProps, item }">
                  <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" />
                </template>
              </v-select>
            </v-col>
            <v-col v-if="form.deviceId && form.decidesStatus && form.alertWhenFailing" cols="12">
              <div class="text-caption text-medium-emphasis">
                The device's own offline alert follows this check (when the device has offline alerts on), so this check's alert may be one more than you need.
              </div>
            </v-col>
            <v-col cols="12">
              <v-switch v-model="form.enabled" color="primary" label="Run this check" density="compact" hide-details />
            </v-col>
          </v-row>
        </v-form>

        <v-alert v-if="testResult" :type="testAlertType" variant="tonal" density="compact" class="mt-4">
          <div class="font-weight-medium">{{ checkStatusInfo(testResult.outcome).label }}: {{ testResult.message }}</div>
          <div class="text-caption">
            Checked {{ testResult.target || 'the address' }} from the NetHelper server<span v-if="testResult.latencyMs != null"> in {{ testResult.latencyMs }} ms</span>.
          </div>
        </v-alert>
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-4">{{ error }}</v-alert>
      </v-card-text>

      <v-card-actions class="flex-wrap">
        <v-btn variant="outlined" prepend-icon="mdi-play" :loading="testing" @click="test">Test</v-btn>
        <v-spacer />
        <v-btn variant="text" @click="$emit('update:modelValue', false)">Cancel</v-btn>
        <v-btn color="primary" variant="flat" :loading="saving" @click="save">{{ check ? 'Save' : 'Add check' }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import checksService from '@/services/checks.service'
import { useDevicesStore } from '@/stores/devices'
import { isNetworkGear } from '@/models/Device'
import {
  PARAM_DEFAULTS, HTTP_SCHEMES, DNS_RECORD_TYPES, MAX_TIMEOUT_SECONDS, MAX_FAILURES_TO_DOWN, ALERT_DELAY_OPTIONS,
  checkTypeInfo, checkStatusInfo, checkTypeLabel, typeOptions, intervalOptions, defaultPort, parseUrl, blankCheck, delayToPicker, pickerToDelay,
  seedCheck, seedName, applySuggestion, AUTH_OPTIONS, SECRET_PARAMS, SECRET_MASK, secretLabel
} from '@/models/checks'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  // A check to edit; null adds one.
  check: { type: Object, default: null },
  // A new check starts on this device (the device page's card).
  deviceId: { type: String, default: null },
  // A new check started elsewhere: { deviceId?, host?, name?, openPorts? } (models/checks.js seedCheck)
  seed: { type: Object, default: null }
})
const emit = defineEmits(['update:modelValue', 'saved'])

const devicesStore = useDevicesStore()
const types = typeOptions()
const intervals = intervalOptions()
const failureOptions = Array.from({ length: MAX_FAILURES_TO_DOWN }, (_, i) => ({
  value: i + 1, title: i === 0 ? '1 failure' : `${i + 1} failures in a row`
}))

const formRef = ref(null)
const form = ref(blankCheck())
const useDeviceAddress = ref(true)
const delay = ref(delayToPicker(null))
const testing = ref(false)
const saving = ref(false)
const testResult = ref(null)
const error = ref('')
const devicesLoading = ref(false)
const suggestions = ref([])
const showSecret = ref(false)

// The type's secret field (a web page's password/token/header value, a RADIUS
// shared secret). A saved one comes back as *** and is kept while the check
// goes to the same place; another host, port or scheme needs it typed again.
const secretField = computed(() => {
  const key = SECRET_PARAMS[form.value.type]
  const label = secretLabel(form.value.type, form.value.params)
  if (!key || !label) return null
  const saved = props.check && props.check.type === form.value.type && props.check.params?.[key] === SECRET_MASK
  const radius = form.value.type === 'radius'
  return {
    key,
    label,
    hint: saved
      ? `Saved; *** keeps it. Changing the host, port${radius ? '' : ' or scheme'} means typing it again.`
      : (radius ? 'NetHelper\'s address must be a RADIUS client of the server, with this secret' : 'Stored encrypted, never shown again')
  }
})
// A focused *** is cleared only when the user starts over: typing replaces it.
function clearMask(event) {
  if (form.value.params[secretField.value?.key] === SECRET_MASK) event.target?.select?.()
}
// The name a seed made ("Printer web page"): follows the type until edited.
const autoName = ref('')

const rules = {
  required: (v) => (v != null && String(v).trim() !== '') || 'Required',
  port: (v) => v === '' || v == null || (Number.isInteger(Number(v)) && v >= 1 && v <= 65535) || 'A port from 1 to 65535',
  timeout: (v) => (Number.isInteger(Number(v)) && v >= 1 && v <= MAX_TIMEOUT_SECONDS && v < form.value.intervalSeconds)
    || `1 to ${MAX_TIMEOUT_SECONDS} seconds, shorter than the interval`
}

// Watched devices only for now (decided 2026-12-20); the model stays open for network gear.
const deviceItems = computed(() => devicesStore.devices
  .filter((d) => !isNetworkGear(d))
  .map((d) => ({ value: d.id, title: d.ipAddress ? `${d.name} (${d.ipAddress})` : d.name, ipAddress: d.ipAddress }))
  .sort((a, b) => a.title.localeCompare(b.title)))
const selectedDevice = computed(() => devicesStore.devices.find((d) => d.id === form.value.deviceId) || null)

const namePlaceholder = computed(() => ({
  http: 'Staff portal', tls: 'Portal certificate', dns: 'Core DNS', banner: 'Mail server', ntp: 'Time server', tcp: 'Database port'
}[form.value.type]))

const testAlertType = computed(() => ({ up: 'success', degraded: 'warning' }[testResult.value?.outcome] || 'error'))

watch(() => props.modelValue, async (open) => {
  if (!open) return
  testResult.value = null
  error.value = ''
  showSecret.value = false
  if (props.check) {
    const c = props.check
    form.value = {
      ...blankCheck(c.type),
      ...c,
      host: c.host || '',
      params: { ...PARAM_DEFAULTS[c.type], ...(c.params || {}) }
    }
    useDeviceAddress.value = Boolean(c.deviceId && !c.host)
    delay.value = delayToPicker(c.alertDelaySeconds)
    suggestions.value = []
  } else if (props.seed) {
    const seeded = seedCheck(props.seed)
    form.value = seeded.check
    suggestions.value = seeded.suggestions
    autoName.value = seeded.check.name
    useDeviceAddress.value = Boolean(props.seed.deviceId)
    delay.value = delayToPicker(null)
  } else {
    form.value = blankCheck('http', props.deviceId)
    useDeviceAddress.value = Boolean(props.deviceId)
    delay.value = delayToPicker(null)
    suggestions.value = []
  }
  devicesLoading.value = true
  try {
    await devicesStore.ensureAllDevices()
    // A device watched a moment ago (the Watch dialog's next step) isn't held yet.
    if (form.value.deviceId && !devicesStore.devices.some((d) => d.id === form.value.deviceId)) await devicesStore.fetchDevices()
  } catch {
    // The picker stays empty; the check can still be standalone.
  } finally {
    devicesLoading.value = false
  }
})

// A device picked while no host is typed: check the device's address (the usual case)
function onDevicePicked(id) {
  if (id && !(form.value.host || '').trim()) useDeviceAddress.value = true
}

function renameFor(type) {
  const base = seedName(props.seed || {})
  if (!autoName.value || form.value.name !== autoName.value || !base) return
  autoName.value = `${base} ${checkTypeLabel(type).toLowerCase()}`.slice(0, 100)
  form.value.name = autoName.value
}

function onTypeChange(type) {
  form.value.params = { ...PARAM_DEFAULTS[type] }
  form.value.port = defaultPort(type, form.value.params)
  renameFor(type)
  testResult.value = null
}

function useSuggestion(suggestion) {
  renameFor(suggestion.type)
  form.value = applySuggestion(form.value, suggestion)
  testResult.value = null
}

function onSchemeChange(scheme) {
  const other = scheme === 'http' ? 443 : 80
  if (!form.value.port || form.value.port === other) form.value.port = defaultPort('http', { scheme })
}

// A pasted URL fills the web check's scheme, host, port and path.
function splitUrl() {
  if (form.value.type !== 'http') return
  const parts = parseUrl(form.value.host)
  if (!parts) return
  form.value.host = parts.host
  form.value.port = parts.port
  form.value.params.scheme = parts.scheme
  form.value.params.path = parts.path
}

function payload() {
  const f = form.value
  const params = { ...f.params }
  if (f.type === 'http' && (params.maxResponseMs === '' || params.maxResponseMs === 0)) params.maxResponseMs = null
  return {
    name: (f.name || '').trim(),
    type: f.type,
    deviceId: f.deviceId || null,
    host: f.deviceId && useDeviceAddress.value ? null : (f.host || '').trim(),
    port: f.port === '' || f.port == null ? null : Number(f.port),
    params,
    intervalSeconds: f.intervalSeconds,
    timeoutSeconds: Number(f.timeoutSeconds),
    failuresToDown: f.failuresToDown,
    enabled: f.enabled,
    alertWhenFailing: f.alertWhenFailing,
    alertDelaySeconds: pickerToDelay(delay.value),
    decidesStatus: Boolean(f.deviceId && f.decidesStatus)
  }
}

async function test() {
  splitUrl()
  testing.value = true
  error.value = ''
  testResult.value = null
  try {
    // Test needs a name only to pass the shared checks.
    // A saved check's id lets the server use its stored secret for a masked one.
    testResult.value = await checksService.test({ ...payload(), name: form.value.name?.trim() || 'Test', ...(props.check && { id: props.check.id }) })
  } catch (e) {
    error.value = e.userMessage || 'Could not run the test'
  } finally {
    testing.value = false
  }
}

async function save() {
  splitUrl()
  const { valid } = await formRef.value.validate()
  if (!valid) return
  saving.value = true
  error.value = ''
  try {
    const row = props.check ? await checksService.update(props.check.id, payload()) : await checksService.create(payload())
    emit('saved', row)
    emit('update:modelValue', false)
  } catch (e) {
    error.value = e.userMessage || 'Could not save the check'
  } finally {
    saving.value = false
  }
}
</script>
