<template>
  <div class="monitoring-settings">
    <div class="mb-4">
      <h2 class="text-h6 font-weight-bold mb-1">Monitoring tools</h2>
      <p class="text-body-2 text-medium-emphasis mb-0">
        NetHelper keeps no long-term history of its own: it hands its current values to Prometheus, Zabbix,
        Nagios and the like, which keep the history and run the rules.
      </p>
    </div>

    <v-alert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-4">{{ loadError }}</v-alert>

    <!-- Metrics export: the site's opt-in -->
    <v-card variant="outlined" :loading="loading" class="mb-4">
      <v-card-title class="d-flex flex-wrap align-center ga-2">
        <v-icon>mdi-chart-timeline-variant</v-icon>
        <span>Metrics export</span>
        <v-chip v-if="config" size="small" variant="tonal" :color="stateChip.color">{{ stateChip.label }}</v-chip>
      </v-card-title>
      <v-card-subtitle class="wrap-subtitle">
        Lets monitoring tools read device status, ping, alerts, cloud syncs and backups, signed in with an API token.
      </v-card-subtitle>

      <v-card-text v-if="config">
        <v-alert v-if="!config.metricsAvailable" type="info" variant="tonal" density="compact" class="mb-4">
          Metrics export is turned off on the server (<code>METRICS_ENABLED=false</code>). The setting below takes
          effect once that is removed and NetHelper is restarted.
        </v-alert>

        <v-switch
          v-model="form.metricsEnabled"
          color="primary"
          hide-details
          label="Allow monitoring tools to read metrics"
        />
        <p class="text-caption text-medium-emphasis mt-2 mb-0">
          Once this is on, any user can make an API token with the <strong>Metrics</strong> data class on the
          MCP Access tab, for their own token. A token shows only the devices its owner's role and its device scope
          allow; NetHelper's own health (scheduled jobs, ping sweeps, queues) only to admin tokens.
          While this is off the endpoints answer "not found" and no token can be given the class; tokens that have it
          keep it.
        </p>

        <v-list density="compact" class="mt-3 wrap-lines" :class="{ 'text-disabled': !config.metricsActive }">
          <v-list-item v-for="endpoint in endpoints" :key="endpoint.path" class="px-0">
            <v-list-item-title><code>{{ endpoint.url }}</code></v-list-item-title>
            <v-list-item-subtitle>{{ endpoint.text }}</v-list-item-subtitle>
          </v-list-item>
        </v-list>
        <p class="text-caption text-medium-emphasis mb-0">
          Setup for each tool, the metric names and the <code>check_nethelper</code> plugin are in
          <code>docs/METRICS.md</code>.
        </p>
      </v-card-text>

      <v-card-actions v-if="config" class="px-4 pb-4">
        <v-btn color="primary" variant="flat" :disabled="form.metricsEnabled === config.metricsEnabled" :loading="saving === 'metrics'" @click="saveMetrics">
          Save
        </v-btn>
      </v-card-actions>
    </v-card>

    <!-- Device links -->
    <v-card variant="outlined" :loading="loading">
      <v-card-title class="d-flex flex-wrap align-center ga-2">
        <v-icon>mdi-open-in-new</v-icon>
        <span>Device links</span>
      </v-card-title>
      <v-card-subtitle class="wrap-subtitle">
        "Open in" links on every device page, to the same device in your monitoring tool or anywhere else.
      </v-card-subtitle>

      <v-card-text v-if="config">
        <v-form ref="linksForm" @submit.prevent="saveLinks">
          <div v-for="(link, index) in links" :key="link.key" class="d-flex flex-wrap align-start ga-2 mb-2">
            <v-text-field
              v-model="link.label"
              class="link-label"
              label="Label"
              placeholder="Zabbix"
              density="compact"
              variant="outlined"
              :counter="DEVICE_LINKS.MAX_LABEL_LENGTH"
              :rules="[labelRule]"
            />
            <v-text-field
              v-model="link.url"
              class="link-url"
              label="URL template"
              placeholder="https://zabbix.example.com/zabbix.php?action=search&search={{name}}"
              density="compact"
              variant="outlined"
              :rules="[urlRule]"
              :hint="exampleFor(link.url)"
              persistent-hint
            />
            <v-btn icon="mdi-delete-outline" variant="text" :aria-label="`Remove link ${index + 1}`" @click="removeLink(index)" />
          </div>
        </v-form>
        <p v-if="!links.length" class="text-body-2 text-medium-emphasis">No device links.</p>

        <v-btn
          variant="text"
          prepend-icon="mdi-plus"
          :disabled="links.length >= DEVICE_LINKS.MAX_LINKS"
          @click="addLink"
        >
          Add link
        </v-btn>

        <div class="text-caption text-medium-emphasis mt-3">
          Each placeholder becomes the device's value; a device without that value shows the link greyed out.
          <div class="d-flex flex-wrap ga-1 mt-1">
            <v-chip v-for="p in PLACEHOLDER_HELP" :key="p.placeholder" size="x-small" variant="outlined" :title="p.text">
              {{ p.placeholder }}
            </v-chip>
          </div>
        </div>
      </v-card-text>

      <v-card-actions v-if="config" class="px-4 pb-4">
        <v-btn color="primary" variant="flat" :disabled="!linksDirty" :loading="saving === 'links'" @click="saveLinks">Save</v-btn>
      </v-card-actions>
    </v-card>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { useMonitoringStore } from '@/stores/monitoring'
import { useNotificationsStore } from '@/stores/notifications'
import { DEVICE_LINKS, PLACEHOLDER_HELP, fillDeviceLink, templateProblem, metricsEndpoints } from '@/models/monitoring'

const monitoring = useMonitoringStore()
const notifications = useNotificationsStore()

// Made up, for the example under each URL field.
const SAMPLE_DEVICE = {
  id: '3f2a…', name: 'core-sw1', ipAddress: '10.0.0.2', serial: 'SG12AB3456', macAddress: 'aa:bb:cc:00:11:22', model: '6300M', location: 'HQ'
}

const config = computed(() => monitoring.config)
const form = reactive({ metricsEnabled: false })
const links = ref([])
const linksForm = ref(null)
const loading = ref(false)
const saving = ref('')
const loadError = ref('')
let nextKey = 0

const endpoints = computed(() => metricsEndpoints(window.location.origin))

const stateChip = computed(() => {
  if (config.value.metricsActive) return { label: 'On', color: 'success' }
  if (config.value.metricsEnabled && !config.value.metricsAvailable) return { label: 'Off on the server', color: 'grey' }
  return { label: 'Off', color: 'grey' }
})

const plainLinks = (list) => list.map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
const linksDirty = computed(() => !!config.value
  && JSON.stringify(plainLinks(links.value)) !== JSON.stringify(config.value.deviceLinks || []))

const labelRule = (v) => {
  const text = (v || '').trim()
  if (!text) return 'A label is required'
  return text.length <= DEVICE_LINKS.MAX_LABEL_LENGTH || `At most ${DEVICE_LINKS.MAX_LABEL_LENGTH} characters`
}
const urlRule = (v) => templateProblem(v) || true

function exampleFor (url) {
  if (templateProblem(url)) return ''
  const { url: filled } = fillDeviceLink(url.trim(), SAMPLE_DEVICE)
  return filled ? `Example: ${filled}` : ''
}

function apply (data) {
  form.metricsEnabled = data.metricsEnabled
  links.value = (data.deviceLinks || []).map((l) => ({ ...l, key: nextKey++ }))
}

function addLink () {
  links.value.push({ label: '', url: '', key: nextKey++ })
}

function removeLink (index) {
  links.value.splice(index, 1)
}

async function load () {
  loading.value = true
  try {
    apply(await monitoring.load({ force: true }))
    loadError.value = ''
  } catch (error) {
    loadError.value = error.userMessage || 'Failed to load the monitoring settings'
  } finally {
    loading.value = false
  }
}

async function saveMetrics () {
  saving.value = 'metrics'
  try {
    const data = await monitoring.save({ metricsEnabled: form.metricsEnabled })
    form.metricsEnabled = data.metricsEnabled
    notifications.showSuccess(data.metricsEnabled ? 'Metrics export turned on' : 'Metrics export turned off')
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to save the monitoring settings')
  } finally {
    saving.value = ''
  }
}

async function saveLinks () {
  const { valid } = await linksForm.value.validate()
  if (!valid) return
  saving.value = 'links'
  try {
    const data = await monitoring.save({ deviceLinks: plainLinks(links.value) })
    links.value = (data.deviceLinks || []).map((l) => ({ ...l, key: nextKey++ }))
    notifications.showSuccess('Device links saved')
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to save the device links')
  } finally {
    saving.value = ''
  }
}

onMounted(load)
</script>

<style scoped>
.link-label {
  flex: 0 0 180px;
}

.link-url {
  flex: 1 1 320px;
}

@media (max-width: 599.98px) {
  .link-label,
  .link-url {
    flex: 1 1 100%;
  }
}
</style>
