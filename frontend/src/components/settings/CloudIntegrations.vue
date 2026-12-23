<template>
  <div>
    <div class="d-flex flex-wrap align-center ga-2 mb-4">
      <div>
        <h3 class="text-h6">Cloud Integrations</h3>
        <div class="text-caption text-medium-emphasis">
          Connect the cloud platforms that manage your devices. You can configure several at
          once — including more than one tenant of the same platform.
        </div>
      </div>
      <v-spacer />
      <v-btn v-if="authStore.isAdmin" color="primary" prepend-icon="mdi-plus" @click="openCreate">
        Add Integration
      </v-btn>
    </div>

    <v-alert v-if="error" type="error" variant="tonal" class="mb-4" closable @click:close="settingsStore.clearError('integrations')">
      {{ error }}
    </v-alert>

    <v-card v-if="!loading && integrations.length === 0" variant="outlined" class="pa-6 text-center">
      <v-icon size="48" color="grey">mdi-cloud-off-outline</v-icon>
      <div class="text-subtitle-1 mt-2">No cloud integrations configured</div>
      <div class="text-caption text-medium-emphasis">
        Devices can still be managed directly over REST/SSH. Add an integration to sync
        inventory from a cloud platform.
      </div>
    </v-card>

    <v-row v-else>
      <v-col v-for="integration in integrations" :key="integration.id" cols="12" md="6">
        <v-card variant="outlined">
          <v-card-title class="d-flex align-center">
            <v-chip :color="providerColor(integration.provider)" size="small" class="mr-2">
              {{ providerLabel(integration.provider) }}
            </v-chip>
            <span class="text-subtitle-1">{{ integration.name }}</span>
            <v-spacer />
            <v-chip v-if="!integration.isActive" size="x-small" color="grey">Inactive</v-chip>
          </v-card-title>

          <v-card-text>
            <div class="text-caption text-medium-emphasis mb-2">{{ integration.baseUrl }}</div>

            <div class="d-flex align-center mb-1">
              <v-icon size="small" class="mr-1">mdi-devices</v-icon>
              <span class="text-body-2">{{ integration._count?.devices ?? 0 }} device(s) attributed</span>
            </div>

            <!-- The scheduled sync is the regular proof the integration works;
                 the connection test is the on-demand check with diagnostics. -->
            <div class="d-flex align-start">
              <v-icon size="small" class="mr-1 mt-px" :color="syncInfo(integration).color">
                {{ syncInfo(integration).icon }}
              </v-icon>
              <div>
                <div class="text-body-2" :title="syncInfo(integration).title">{{ syncInfo(integration).text }}</div>
                <div v-if="syncInfo(integration).detail" class="text-caption text-error">{{ syncInfo(integration).detail }}</div>
              </div>
            </div>

            <div class="d-flex align-center mt-1 text-medium-emphasis">
              <v-icon size="x-small" class="mr-1" :color="lastTestInfo(integration).color">
                {{ lastTestInfo(integration).icon }}
              </v-icon>
              <span class="text-caption" :title="lastTestInfo(integration).title">{{ lastTestInfo(integration).text }}</span>
            </div>

            <!-- Push stream from the cloud (Mist): status changes arrive within a minute -->
            <div v-if="integration.eventStream" class="d-flex align-center mt-1">
              <v-icon size="small" class="mr-1" :color="streamInfo(integration.eventStream).color">
                {{ streamInfo(integration.eventStream).icon }}
              </v-icon>
              <span class="text-body-2">{{ streamInfo(integration.eventStream).label }}</span>
            </div>

            <!-- Result of a test run in this session, with the provider's own
                 error details rather than just the summary toast. -->
            <v-alert
              v-if="testResults[integration.id]"
              :type="testResults[integration.id].success ? 'success' : 'error'"
              variant="tonal"
              density="compact"
              class="mt-3"
              closable
              @click:close="delete testResults[integration.id]"
            >
              <div class="text-body-2 font-weight-medium">{{ testResults[integration.id].message }}</div>
              <template v-if="testResults[integration.id].details">
                <div v-if="testResults[integration.id].details.explanation" class="text-body-2 mt-1">
                  {{ testResults[integration.id].details.explanation }}
                </div>
                <dl class="test-details text-caption mt-2">
                  <template v-for="row in detailRows(testResults[integration.id].details)" :key="row.label">
                    <dt>{{ row.label }}</dt>
                    <dd>{{ row.value }}</dd>
                  </template>
                </dl>
                <ul v-if="testResults[integration.id].details.actions?.length" class="text-body-2 mt-2 pl-4">
                  <li v-for="action in testResults[integration.id].details.actions" :key="action">{{ action }}</li>
                </ul>
                <a
                  v-if="testResults[integration.id].details.documentation"
                  :href="testResults[integration.id].details.documentation"
                  target="_blank"
                  rel="noopener"
                  class="text-body-2 d-inline-block mt-2"
                >Provider documentation</a>
              </template>
            </v-alert>
          </v-card-text>

          <v-card-actions>
            <ActionButton
              v-if="authStore.isAdmin"
              size="small"
              variant="text"
              icon="mdi-connection"
              label="Test"
              :loading="testingId === integration.id"
              @click="testIntegration(integration)"
            />
            <ActionButton
              v-if="canEdit"
              size="small"
              variant="text"
              icon="mdi-sync"
              label="Sync devices"
              :loading="syncingId === integration.id"
              @click="syncIntegration(integration)"
            />
            <ActionButton
              v-if="canEdit"
              size="small"
              variant="text"
              icon="mdi-cloud-download-outline"
              label="Back up scopes"
              :loading="scopeBackupId === integration.id"
              @click="backUpScopes(integration)"
            />
            <v-spacer />
            <template v-if="authStore.isAdmin">
              <v-btn size="small" variant="text" icon="mdi-pencil" @click="openEdit(integration)" />
              <v-btn size="small" variant="text" icon="mdi-delete" color="error" @click="confirmDelete(integration)" />
            </template>
          </v-card-actions>
        </v-card>
      </v-col>
    </v-row>

    <!-- Create / Edit dialog -->
    <v-dialog v-model="dialog" max-width="600" :fullscreen="$vuetify.display.xs" persistent>
      <v-card>
        <v-card-title>{{ editing ? 'Edit Cloud Integration' : 'Add Cloud Integration' }}</v-card-title>
        <v-card-text>
          <v-form ref="formRef">
            <v-select
              v-model="form.provider"
              :items="providerItems"
              item-title="title"
              item-value="value"
              label="Platform"
              :disabled="editing"
              :hint="editing ? 'The platform cannot be changed after creation' : 'Which cloud platform manages these devices?'"
              persistent-hint
              class="mb-3"
              @update:model-value="onProviderChange"
            />

            <v-alert
              v-if="selectedProvider?.preview"
              type="info"
              variant="tonal"
              density="compact"
              class="mb-3"
            >
              Preview: this integration was built from the vendor's API documentation and has not
              been proven on real equipment yet. It only reads. Please report anything that looks wrong.
            </v-alert>

            <v-text-field
              v-model="form.name"
              label="Name"
              hint="A label for this tenant, e.g. &quot;Prod Central&quot; or &quot;EU Mist Org&quot;"
              persistent-hint
              class="mb-3"
              :rules="[v => !!v || 'A name is required']"
            />

            <!-- Providers whose tenants live in a specific regional cloud
                 (Mist, Central) get a picker, with Custom for unlisted
                 (private) instances; everyone else types a base URL. -->
            <v-select
              v-if="regions.length"
              :model-value="regionChoice"
              :items="regionItems"
              item-title="label"
              item-value="baseUrl"
              label="Region / Cluster"
              :hint="selectedProvider?.regionHint"
              persistent-hint
              class="mb-3"
              @update:model-value="onRegionChange"
            />
            <v-text-field
              v-if="!regions.length || regionChoice === CUSTOM_REGION"
              v-model="form.baseUrl"
              label="API Base URL"
              :placeholder="regions.length ? 'https://central.example.com' : undefined"
              :hint="regions.length ? 'The API gateway of an instance not listed above' : `Default: ${selectedProvider?.defaultBaseUrl || ''}`"
              persistent-hint
              :rules="regions.length ? [baseUrlRule] : []"
              class="mb-3"
            />

            <!-- Credential fields are driven by the provider catalog from the API,
                 so a new provider needs no changes here. -->
            <v-text-field
              v-for="field in credentialFields"
              :key="field.key"
              v-model="form.credentials[field.key]"
              :label="field.label"
              :type="field.secret && !revealed[field.key] ? 'password' : 'text'"
              :append-inner-icon="field.secret ? (revealed[field.key] ? 'mdi-eye-off' : 'mdi-eye') : undefined"
              :hint="field.secret && editing ? 'Leave blank to keep the stored value (same server only)' : field.hint"
              :persistent-hint="(field.secret && editing) || !!field.hint"
              :rules="(field.secret && editing) || field.optional ? [] : [v => !!v || `${field.label} is required`]"
              class="mb-3"
              @click:append-inner="revealed[field.key] = !revealed[field.key]"
            />

            <v-switch v-model="form.isActive" label="Active" color="primary" density="compact" hide-details />
          </v-form>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="dialog = false">Cancel</v-btn>
          <v-btn color="primary" :loading="saving" @click="save">Save</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Delete confirmation -->
    <v-dialog v-model="deleteDialog" max-width="480">
      <v-card>
        <v-card-title>Delete integration?</v-card-title>
        <v-card-text>
          <p>
            <strong>{{ pendingDelete?.name }}</strong> will be removed. Devices synced from it are
            kept as directly managed devices, watched by ping only. Adding the integration again
            takes them back.
          </p>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="deleteDialog = false">Cancel</v-btn>
          <v-btn color="error" :loading="deleting" @click="doDelete">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-snackbar v-model="snackbar.show" :color="snackbar.color" :timeout="5000">
      {{ snackbar.message }}
    </v-snackbar>
  </div>
</template>

<script setup>
import { ref, computed, reactive, onMounted, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settings'
import { useDevicesStore } from '@/stores/devices'
import { useBackupsStore } from '@/stores/backups'
import { useAuthStore } from '@/stores/auth'
import { CloudProviderInfo } from '@/models/vendors'
import { lastSyncInfo, lastTestInfo } from '@/models/cloud-integrations'
import ActionButton from '@/components/common/ActionButton.vue'

const settingsStore = useSettingsStore()
const devicesStore = useDevicesStore()
const backupsStore = useBackupsStore()
const {
  cloudIntegrations: integrations,
  cloudProviders,
  integrationsLoading: loading,
  integrationsError: error,
} = storeToRefs(settingsStore)
const authStore = useAuthStore()
// Integrations are created, edited, tested and deleted by admins; syncing and
// scope backups are operator+
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

const dialog = ref(false)
const formRef = ref(null)
const deleteDialog = ref(false)
const editing = ref(null)
const pendingDelete = ref(null)
const saving = ref(false)
const deleting = ref(false)
const testingId = ref(null)
const syncingId = ref(null)
const scopeBackupId = ref(null)
const revealed = reactive({})
// Latest test result per integration id (this session only; the persisted
// lastTestStatus is the summary).
const testResults = reactive({})
const snackbar = reactive({ show: false, message: '', color: 'success' })

const form = reactive({
  provider: null,
  name: '',
  baseUrl: '',
  credentials: {},
  isActive: true,
})

// Only providers the backend has actually implemented can be added.
const providerItems = computed(() =>
  cloudProviders.value.map(p => ({
    value: p.id,
    title: p.implemented ? (p.preview ? `${p.label} (preview)` : p.label) : `${p.label} (coming soon)`,
    props: { disabled: !p.implemented },
  }))
)

const selectedProvider = computed(() =>
  cloudProviders.value.find(p => p.id === form.provider)
)

const credentialFields = computed(() => selectedProvider.value?.credentialFields || [])

const regions = computed(() => selectedProvider.value?.regions || [])

// Sentinel picker value for a base URL that is not one of the listed regions
// (a private or dedicated instance); the URL itself is typed in a text field.
const CUSTOM_REGION = '__custom__'
const customRegion = ref(false)

const regionItems = computed(() => [...regions.value, { label: 'Custom…', baseUrl: CUSTOM_REGION }])

const isListedRegion = (baseUrl) => regions.value.some(r => r.baseUrl === baseUrl)

const regionChoice = computed(() =>
  customRegion.value || !isListedRegion(form.baseUrl) ? CUSTOM_REGION : form.baseUrl
)

const onRegionChange = (value) => {
  customRegion.value = value === CUSTOM_REGION
  form.baseUrl = customRegion.value ? '' : value
}

const baseUrlRule = (value) => {
  try {
    const url = new URL(String(value || '').trim())
    return ['http:', 'https:'].includes(url.protocol) || 'Enter an http(s) URL'
  } catch {
    return 'Enter a URL, e.g. https://central.example.com'
  }
}

const providerLabel = (id) =>
  cloudProviders.value.find(p => p.id === id)?.label || CloudProviderInfo[id]?.label || id

const providerColor = (id) => CloudProviderInfo[id]?.color || 'grey'

// Key facts of a test, in the order an operator reads them: who the
// credential authenticated as on success, the failed call otherwise.
const detailRows = (details) => [
  { label: 'Account', value: details.email },
  { label: 'Org ID', value: details.orgId },
  { label: 'Access', value: details.role },
  { label: 'Request', value: [details.method, details.endpoint].filter(Boolean).join(' ') },
  { label: 'HTTP status', value: details.statusCode },
  { label: 'Provider error', value: details.providerError },
  { label: 'Provider message', value: details.providerMessage },
  { label: 'Response time', value: details.responseTime },
].filter(row => row.value)

const formatDate = (value) => (value ? new Date(value).toLocaleString() : '')

// integration.eventStream: { state, connectedAt, lastMessageAt, lastError } (backend cloud-stream.service).
function streamInfo(stream) {
  if (stream.state === 'connected') {
    return {
      icon: 'mdi-access-point',
      color: 'success',
      label: stream.lastMessageAt
        ? `Event stream connected, last report ${formatDate(stream.lastMessageAt)}`
        : 'Event stream connected, no reports yet',
    }
  }
  if (stream.state === 'disconnected') {
    return { icon: 'mdi-access-point-off', color: 'warning', label: `Event stream down (${stream.lastError || 'disconnected'}), retrying` }
  }
  if (stream.state === 'connecting') return { icon: 'mdi-progress-clock', color: 'info', label: 'Event stream connecting' }
  return { icon: 'mdi-access-point-off', color: 'grey', label: 'Event stream stopped' }
}

const resetForm = (provider = null) => {
  form.provider = provider
  form.name = ''
  form.baseUrl = cloudProviders.value.find(p => p.id === provider)?.defaultBaseUrl || ''
  form.credentials = {}
  form.isActive = true
  customRegion.value = false
  Object.keys(revealed).forEach(k => delete revealed[k])
}

const onProviderChange = (provider) => {
  form.baseUrl = cloudProviders.value.find(p => p.id === provider)?.defaultBaseUrl || ''
  form.credentials = {}
  customRegion.value = false
}

const openCreate = () => {
  editing.value = null
  const firstImplemented = cloudProviders.value.find(p => p.implemented)
  resetForm(firstImplemented?.id || null)
  dialog.value = true
}

const openEdit = (integration) => {
  editing.value = integration
  form.provider = integration.provider
  form.name = integration.name
  form.baseUrl = integration.baseUrl
  customRegion.value = false
  // Non-secret credential values come back from the API; secrets are masked
  // and left blank so a blank submit means "unchanged".
  form.credentials = {}
  for (const field of cloudProviders.value.find(p => p.id === integration.provider)?.credentialFields || []) {
    form.credentials[field.key] = field.secret ? '' : (integration.credentials?.[field.key] || '')
  }
  form.isActive = integration.isActive
  dialog.value = true
}

const notify = (message, color = 'success') => {
  snackbar.message = message
  snackbar.color = color
  snackbar.show = true
}

const save = async () => {
  const { valid } = await formRef.value.validate()
  if (!valid) return
  saving.value = true
  try {
    if (editing.value) {
      // Drop blank secrets so the backend keeps the stored value. Blank
      // non-secret fields are sent, so an optional one can be cleared.
      const credentials = {}
      for (const field of credentialFields.value) {
        const value = form.credentials[field.key] ?? ''
        if (field.secret && value === '') continue
        credentials[field.key] = value
      }
      await settingsStore.updateCloudIntegration(editing.value.id, {
        name: form.name,
        baseUrl: form.baseUrl,
        credentials,
        isActive: form.isActive,
      })
      notify('Integration updated')
    } else {
      await settingsStore.createCloudIntegration({
        provider: form.provider,
        name: form.name,
        baseUrl: form.baseUrl,
        credentials: { ...form.credentials },
        isActive: form.isActive,
      })
      notify('Integration created')
    }
    dialog.value = false
  } catch (err) {
    notify(err.message || 'Save failed', 'error')
  } finally {
    saving.value = false
  }
}

const testIntegration = async (integration) => {
  testingId.value = integration.id
  try {
    const result = await settingsStore.testCloudIntegration(integration.id)
    testResults[integration.id] = result
    notify(
      result.success ? result.message : `${result.message} (details on the integration card)`,
      result.success ? 'success' : 'error'
    )
  } catch (err) {
    notify(err.message || 'Test failed', 'error')
  } finally {
    testingId.value = null
  }
}

// The integration's org/site (Mist) or scope (Central) configuration.
const backUpScopes = async (integration) => {
  scopeBackupId.value = integration.id
  try {
    await backupsStore.runScopeBackup(integration.id)
    notify(`Scope backup started for ${integration.name}`)
  } catch (err) {
    notify(err.userMessage || err.message || 'Scope backup failed', 'error')
  } finally {
    scopeBackupId.value = null
  }
}

const syncIntegration = async (integration) => {
  syncingId.value = integration.id
  try {
    await devicesStore.syncDevices(integration.id)
    notify(`Device sync started for ${integration.name}`)
  } catch (err) {
    notify(err.message || 'Sync failed', 'error')
  } finally {
    syncingId.value = null
  }
}

const confirmDelete = (integration) => {
  pendingDelete.value = integration
  deleteDialog.value = true
}

const doDelete = async () => {
  deleting.value = true
  try {
    const released = await settingsStore.deleteCloudIntegration(pendingDelete.value.id)
    notify(released
      ? `Integration deleted. ${released} device${released === 1 ? ' is' : 's are'} now watched by ping only.`
      : 'Integration deleted')
    // The loaded device list still shows them as cloud devices.
    if (released && devicesStore.devices.length) devicesStore.fetchDevices().catch(() => {})
    deleteDialog.value = false
  } catch (err) {
    notify(err.message || 'Delete failed', 'error')
  } finally {
    deleting.value = false
  }
}

const syncInfo = (integration) => lastSyncInfo(integration.lastSync, { isActive: integration.isActive })

onMounted(() => settingsStore.fetchCloudIntegrations())
// A sync finished (scheduled or from this page): show its result.
watch(() => devicesStore.syncFinishedAt, (at) => {
  if (at) settingsStore.fetchCloudIntegrations().catch(() => {})
})
</script>

<style scoped>
.test-details {
  display: grid;
  grid-template-columns: max-content 1fr;
  column-gap: 12px;
  row-gap: 2px;
}

.test-details dt {
  font-weight: 500;
}

.test-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
