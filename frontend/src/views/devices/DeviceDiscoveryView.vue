<template>
  <div class="device-discovery-view">
    <v-container fluid class="pa-4">
      <!-- Header Section -->
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-6">
        <div>
          <h1 class="text-h4 font-weight-bold mb-1">Device Discovery</h1>
          <p class="text-subtitle-1 text-medium-emphasis mb-0">
            Scan your network for Aruba and Juniper devices and import them into the inventory
          </p>
        </div>

        <div class="d-flex flex-wrap align-center ga-2">
          <ActionButton
            variant="outlined"
            icon="mdi-refresh"
            label="Refresh"
            :loading="discoveryStore.scansLoading"
            @click="refreshScans"
          />

          <ActionButton
            v-if="canEdit"
            color="secondary"
            icon="mdi-radar"
            label="New Scan"
            keep-label
            :disabled="discoveryStore.isScanning"
            @click="openScanDialog"
          />
        </div>
      </div>

      <!-- Active Scan Progress -->
      <v-card v-if="discoveryStore.isScanning" class="mb-6" variant="tonal" color="info">
        <v-card-text>
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-2">
            <div class="d-flex align-center">
              <v-progress-circular
                indeterminate
                size="20"
                width="2"
                color="info"
                class="mr-3"
              />
              <span class="text-subtitle-1 font-weight-medium">Discovery scan in progress</span>
              <v-chip v-if="scanPhase" size="small" variant="flat" color="info" class="ml-3">
                {{ scanPhase }}
              </v-chip>
            </div>
            <span class="text-h6 font-weight-bold">{{ scanProgressValue }}%</span>
          </div>

          <v-progress-linear
            :model-value="scanProgressValue"
            color="info"
            height="8"
            rounded
          />

          <div v-if="scanMessage" class="text-body-2 text-medium-emphasis mt-2">
            {{ scanMessage }}
          </div>
        </v-card-text>
      </v-card>

      <!-- Scan History -->
      <v-card class="mb-6">
        <v-card-title class="d-flex align-center">
          <v-icon class="mr-2">mdi-history</v-icon>
          Scan History
        </v-card-title>

        <v-data-table
          :headers="shownScanHeaders"
          :items="discoveryStore.scans"
          :loading="discoveryStore.scansLoading"
          item-value="id"
          density="comfortable"
          :items-per-page="10"
          no-data-text="No discovery scans yet. Start a new scan to find devices on your network."
        >
          <template #item.status="{ item }">
            <v-chip
              :color="getScanStatusColor(item.status)"
              size="small"
              variant="flat"
            >
              {{ item.status }}
            </v-chip>
          </template>

          <template #item.subnets="{ item }">
            <span class="text-body-2">{{ formatSubnets(item.subnets) }}</span>
          </template>

          <template #item.discovered="{ item }">
            {{ item._count?.discoveredDevices ?? 0 }}
          </template>

          <template #item.createdAt="{ item }">
            {{ formatDate(item.createdAt) }}
          </template>

          <template #item.actions="{ item }">
            <v-btn
              icon="mdi-eye"
              size="small"
              variant="text"
              :loading="discoveryStore.activeScanLoading && discoveryStore.activeScan?.id === item.id"
              @click="viewScan(item)"
            >
              <v-icon>mdi-eye</v-icon>
              <v-tooltip activator="parent" location="top">View Results</v-tooltip>
            </v-btn>
            <v-btn
              v-if="isAdmin"
              icon="mdi-delete"
              size="small"
              variant="text"
              color="error"
              @click="confirmDeleteScan(item)"
            >
              <v-icon>mdi-delete</v-icon>
              <v-tooltip activator="parent" location="top">Delete Scan</v-tooltip>
            </v-btn>
          </template>
        </v-data-table>
      </v-card>

      <!-- Scan Results -->
      <v-card v-if="discoveryStore.activeScan">
        <v-card-title class="d-flex align-center flex-wrap">
          <v-icon class="mr-2">mdi-lan-connect</v-icon>
          Scan Results
          <v-chip size="small" variant="tonal" class="ml-3">
            {{ formatDate(discoveryStore.activeScan.createdAt) }}
          </v-chip>

          <v-spacer />

          <v-chip size="small" variant="tonal" color="primary" class="mr-2">
            {{ discoveryStore.activeScan.totalHosts }} hosts
          </v-chip>
          <v-chip size="small" variant="tonal" color="success" class="mr-2">
            {{ discoveryStore.activeScan.vendorHosts }} known vendor
          </v-chip>
          <v-chip size="small" variant="tonal" color="info">
            {{ discoveryStore.newDevices.length }} new
          </v-chip>
        </v-card-title>

        <v-card-text v-if="discoveryStore.activeScan.status === 'failed'" class="pt-0">
          <v-alert type="error" variant="tonal" density="compact">
            Scan failed: {{ discoveryStore.activeScan.error || 'Unknown error' }}
          </v-alert>
        </v-card-text>

        <v-card-text class="pb-0">
          <div class="d-flex align-center flex-wrap ga-4">
            <v-btn-toggle
              v-model="resultsFilter"
              class="results-filter"
              color="primary"
              variant="outlined"
              density="compact"
              mandatory
            >
              <v-btn value="all">All</v-btn>
              <v-btn value="known">Known Vendors</v-btn>
              <v-btn value="new">New Only</v-btn>
            </v-btn-toggle>

            <v-text-field
              v-model="resultsSearch"
              label="Search results"
              prepend-inner-icon="mdi-magnify"
              variant="outlined"
              density="compact"
              hide-details
              clearable
              class="results-search"
            />
            <!-- Hosts that aren't network gear (printers, cameras...) can be watched: ping only -->
            <v-btn
              v-if="canEdit && watchSelection.length"
              color="primary"
              variant="tonal"
              prepend-icon="mdi-eye-plus-outline"
              @click="openWatchDialog(selectedHosts)"
            >
              Watch {{ watchSelection.length }} selected
            </v-btn>
          </div>
        </v-card-text>

        <v-data-table
          v-model="watchSelection"
          :headers="shownResultHeaders"
          :items="filteredResults"
          :loading="discoveryStore.activeScanLoading"
          :search="resultsSearch"
          item-value="id"
          :show-select="canEdit"
          :item-selectable="canWatch"
          density="comfortable"
          :items-per-page="25"
          no-data-text="No devices found in this scan"
        >
          <template #item.ipAddress="{ item }">
            <span class="font-weight-medium">{{ item.ipAddress }}</span>
          </template>

          <template #item.macAddress="{ item }">
            <div v-if="item.macAddress" class="d-flex align-center text-no-wrap">
              <span>{{ item.macAddress }}</span>
              <v-icon
                v-if="macSourceInfo(item)"
                size="x-small"
                class="ml-1 text-medium-emphasis"
                :aria-label="`MAC from ${macSourceInfo(item).label}`"
              >
                {{ macSourceInfo(item).icon }}
                <v-tooltip activator="parent" location="top">
                  <strong>{{ macSourceInfo(item).label }}.</strong> {{ macSourceInfo(item).tooltip }}
                </v-tooltip>
              </v-icon>
            </div>
            <div v-else class="d-flex align-center text-medium-emphasis text-no-wrap">
              —
              <v-icon
                v-if="macMissingInfo(item)"
                size="x-small"
                class="ml-1"
                aria-label="Why there is no MAC"
              >
                mdi-help-circle-outline
                <v-tooltip activator="parent" location="top" max-width="360">{{ macMissingInfo(item) }}</v-tooltip>
              </v-icon>
            </div>
          </template>

          <template #item.vendor="{ item }">
            <div class="d-flex align-center">
              <v-icon
                v-if="item.matchedVendor"
                color="success"
                size="small"
                class="mr-1"
              >
                mdi-check-decagram
              </v-icon>
              {{ item.vendor || '—' }}
            </div>
          </template>

          <template #item.openPorts="{ item }">
            <span class="text-body-2">{{ (item.openPorts || []).join(', ') || '—' }}</span>
          </template>

          <template #item.suggestedType="{ item }">
            <v-chip
              v-if="item.suggestedType"
              size="small"
              variant="tonal"
              color="primary"
            >
              {{ formatDeviceType(item.suggestedType) }}
            </v-chip>
            <span v-else class="text-medium-emphasis">—</span>
          </template>

          <template #item.centralMatch="{ item }">
            <v-chip
              v-if="item.centralMatch"
              size="small"
              variant="tonal"
              color="success"
            >
              {{ item.centralMatch.deviceName || item.centralMatch.serial }}
              <v-tooltip activator="parent" location="top">
                Matched in {{ item.centralMatch.integrationName || cloudProviderLabel(item.centralMatch.provider, { short: false }) }}:
                {{ item.centralMatch.model || 'Unknown model' }}
                ({{ item.centralMatch.status || 'unknown status' }})
              </v-tooltip>
            </v-chip>
            <span v-else class="text-medium-emphasis">—</span>
          </template>

          <template #item.inventory="{ item }">
            <v-chip
              v-if="inventoryInfo(item)"
              size="small"
              variant="tonal"
              :color="inventoryInfo(item).color"
              :prepend-icon="inventoryInfo(item).icon"
              :to="`/devices/${item.inventory.id}`"
            >
              {{ inventoryInfo(item).label }}
              <v-tooltip activator="parent" location="top">{{ inventoryInfo(item).tooltip }}</v-tooltip>
            </v-chip>
            <span v-else class="text-medium-emphasis">—</span>
          </template>

          <template #item.status="{ item }">
            <v-chip
              :color="getDiscoveredStatusColor(item.status)"
              size="small"
              variant="flat"
            >
              {{ item.status }}
            </v-chip>
          </template>

          <template #item.actions="{ item }">
            <v-btn
              v-if="canEdit && item.ipAddress"
              icon="mdi-heart-plus-outline"
              size="small"
              variant="text"
              class="mr-1"
              aria-label="Add check"
              title="Add a service check: a web page, a certificate, a greeting (from its open ports)"
              @click="openCheckDialog(item)"
            />
            <v-btn
              v-if="inventoryInfo(item)?.known"
              size="small"
              variant="text"
              prepend-icon="mdi-open-in-app"
              :to="`/devices/${item.inventory.id}`"
            >
              Open
            </v-btn>
            <template v-else-if="item.status === 'new' && canEdit">
              <v-btn
                size="small"
                color="primary"
                variant="tonal"
                class="mr-2"
                @click="openImportDialog(item)"
              >
                Import
              </v-btn>
              <v-btn
                v-if="canWatch(item)"
                size="small"
                variant="tonal"
                class="mr-2"
                title="Add as a watched device: NetHelper only pings it"
                @click="openWatchDialog([item])"
              >
                Watch
              </v-btn>
              <v-btn
                size="small"
                variant="text"
                :loading="ignoringId === item.id"
                @click="ignoreDevice(item)"
              >
                Ignore
              </v-btn>
            </template>
            <span v-else-if="!canEdit" class="text-medium-emphasis text-body-2">—</span>
          </template>
        </v-data-table>
      </v-card>
    </v-container>

    <!-- New Scan Dialog -->
    <v-dialog
      v-model="showScanDialog"
      max-width="600px"
      :fullscreen="$vuetify.display.xs"
      persistent
    >
      <v-card>
        <v-card-title class="text-h5">
          Start Discovery Scan
        </v-card-title>

        <v-card-text>
          <v-container>
            <v-row>
              <v-col cols="12">
                <v-switch
                  v-model="autoDetectSubnets"
                  label="Auto-detect subnets from server interfaces"
                  color="primary"
                  :disabled="!discoveryStore.hostNetwork"
                  :hint="autoDetectHint"
                  :persistent-hint="!!autoDetectHint"
                  :hide-details="!autoDetectHint"
                />
              </v-col>

              <v-col v-if="!discoveryStore.hostNetwork" cols="12">
                <v-alert type="info" variant="tonal" density="compact">
                  NetHelper runs in Docker's bridge network, so it can't see this server's own
                  subnets. Enter the subnets to scan. Host networking also lets discovery read
                  MAC addresses on the server's own segment (see "Network access and discovery"
                  in docs/INSTALL.md).
                </v-alert>
              </v-col>

              <v-col v-if="!autoDetectSubnets" cols="12">
                <v-combobox
                  v-model="selectedSubnets"
                  :items="suggestedSubnetItems"
                  :loading="discoveryStore.subnetsLoading"
                  label="Subnets to Scan"
                  variant="outlined"
                  multiple
                  chips
                  closable-chips
                  clearable
                  hint="Select suggested subnets or type CIDR ranges (e.g. 192.168.1.0/24) and press Enter"
                  persistent-hint
                  :rules="[rules.subnetList]"
                />
              </v-col>

              <v-col cols="12">
                <v-alert type="info" variant="tonal" density="compact">
                  The scan performs a ping sweep followed by port fingerprinting.
                  Larger subnets take longer to complete. Progress is reported in real time.
                </v-alert>
              </v-col>
            </v-row>
          </v-container>
        </v-card-text>

        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn
            variant="text"
            @click="closeScanDialog"
          >
            Cancel
          </v-btn>
          <v-btn
            color="primary"
            variant="flat"
            :loading="discoveryStore.starting"
            @click="startScan"
          >
            Start Scan
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- A service check on a host (or the watched device it already is) -->
    <CheckFormDialog v-model="showCheckDialog" :seed="checkSeed" @saved="onCheckSaved" />

    <!-- Watch discovered hosts (ping only) -->
    <WatchDeviceDialog v-model="showWatchDialog" :discovered="watchTargets" @watched="onWatched" />

    <!-- Import Device Dialog -->
    <ImportDiscoveredDialog
      v-model="showImportDialog"
      :target="importTarget"
      @imported="onImported"
      @error="(message) => showSnackbar(message, 'error')"
    />

    <!-- Delete Scan Confirmation Dialog -->
    <v-dialog
      v-model="showDeleteDialog"
      max-width="450px"
    >
      <v-card>
        <v-card-title class="text-h5">
          Delete Scan
        </v-card-title>

        <v-card-text>
          Are you sure you want to delete this scan and all of its results?
          This action cannot be undone.
        </v-card-text>

        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn
            variant="text"
            @click="showDeleteDialog = false"
          >
            Cancel
          </v-btn>
          <v-btn
            color="error"
            variant="flat"
            :loading="deleting"
            @click="deleteScan"
          >
            Delete
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Snackbar for notifications -->
    <v-snackbar
      v-model="snackbar.show"
      :color="snackbar.color"
      :timeout="snackbar.timeout"
      location="bottom right"
    >
      {{ snackbar.message }}
      <template #actions>
        <v-btn
          icon="mdi-close"
          variant="text"
          @click="snackbar.show = false"
        >
        </v-btn>
      </template>
    </v-snackbar>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useDiscoveryStore } from '@/stores/discovery'
import { useWebSocket } from '@/composables/useWebSocket'
import ImportDiscoveredDialog from '@/components/discovery/ImportDiscoveredDialog.vue'
import WatchDeviceDialog from '@/components/devices/WatchDeviceDialog.vue'
import CheckFormDialog from '@/components/checks/CheckFormDialog.vue'
import ActionButton from '@/components/common/ActionButton.vue'
import { cloudProviderLabel } from '@/models/vendors'
import { inventoryInfo } from '@/models/discovered-inventory'
import { macSourceInfo, macMissingInfo } from '@/models/discovery-mac'
import { usePhoneColumns } from '@/composables/usePhoneColumns'

const authStore = useAuthStore()
const discoveryStore = useDiscoveryStore()
// Keeps the shared socket open while this page is mounted
useWebSocket()

// Component state
const showScanDialog = ref(false)
const showImportDialog = ref(false)
const showDeleteDialog = ref(false)
const autoDetectSubnets = ref(true)
const selectedSubnets = ref([])
const resultsFilter = ref('all')
const resultsSearch = ref('')
const deleting = ref(false)
const ignoringId = ref(null)
const importTarget = ref(null)
const scanToDelete = ref(null)

const snackbar = ref({
  show: false,
  message: '',
  color: 'success',
  timeout: 4000
})

// Form validation rules
const cidrPattern = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/
const rules = {
  subnetList: value => {
    if (!value || value.length === 0) return 'Select at least one subnet or enable auto-detect'
    const invalid = value.find(subnet => !cidrPattern.test(subnet))
    return invalid ? `"${invalid}" is not a valid CIDR range (e.g. 192.168.1.0/24)` : true
  }
}

// Table headers
const scanHeaders = [
  { title: 'Started', key: 'createdAt' },
  { title: 'Status', key: 'status' },
  { title: 'Subnets', key: 'subnets', sortable: false },
  { title: 'Hosts', key: 'totalHosts' },
  { title: 'Known vendor', key: 'vendorHosts' },
  { title: 'Discovered', key: 'discovered', sortable: false },
  { title: 'Actions', key: 'actions', sortable: false, align: 'end' }
]
const shownScanHeaders = usePhoneColumns(scanHeaders, ['createdAt', 'status', 'totalHosts', 'actions'])

const resultHeaders = [
  { title: 'IP Address', key: 'ipAddress' },
  { title: 'MAC Address', key: 'macAddress' },
  { title: 'Vendor', key: 'vendor' },
  { title: 'Hostname', key: 'hostname' },
  { title: 'Open Ports', key: 'openPorts', sortable: false },
  { title: 'Suggested Type', key: 'suggestedType' },
  { title: 'Cloud Match', key: 'centralMatch', sortable: false },
  { title: 'In inventory', key: 'inventory', sortable: false },
  { title: 'Status', key: 'status' },
  { title: 'Actions', key: 'actions', sortable: false, align: 'end', cellProps: { class: 'text-no-wrap' } }
]
const shownResultHeaders = usePhoneColumns(resultHeaders, ['ipAddress', 'vendor', 'hostname', 'inventory', 'status', 'actions'])

const isAdmin = computed(() => authStore.user?.role === 'admin')
// Scan, import and ignore are operator+
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

const scanProgressValue = computed(() => discoveryStore.scanProgress?.progress ?? discoveryStore.runningScan?.progress ?? 0)
const scanPhase = computed(() => discoveryStore.scanProgress?.phase || null)
const scanMessage = computed(() => discoveryStore.scanProgress?.message || null)

// What auto-detect scans, once the server's subnets are known.
const autoDetectHint = computed(() => {
  if (!autoDetectSubnets.value || !discoveryStore.hostNetwork) return ''
  const list = suggestedSubnetItems.value
  return list.length ? `Scans ${list.join(', ')}` : ''
})

const suggestedSubnetItems = computed(() =>
  discoveryStore.subnets.map(entry => entry.subnet)
)

const filteredResults = computed(() => {
  const devices = discoveryStore.discoveredDevices
  if (resultsFilter.value === 'known') {
    return devices.filter(device => device.matchedVendor)
  }
  if (resultsFilter.value === 'new') {
    return devices.filter(device => device.status === 'new')
  }
  return devices
})

// Formatters
const formatDate = (value) => {
  if (!value) return '—'
  return new Date(value).toLocaleString()
}

const formatSubnets = (subnets) => {
  if (!subnets || subnets.length === 0) return '—'
  return Array.isArray(subnets) ? subnets.join(', ') : String(subnets)
}

const formatDeviceType = (type) => {
  const labels = {
    access_point: 'Access Point',
    switch: 'Switch',
    gateway: 'Gateway'
  }
  return labels[type] || type
}

const getScanStatusColor = (status) => {
  const colors = {
    pending: 'grey',
    running: 'info',
    completed: 'success',
    failed: 'error'
  }
  return colors[status] || 'grey'
}

const getDiscoveredStatusColor = (status) => {
  const colors = {
    new: 'info',
    imported: 'success',
    ignored: 'grey'
  }
  return colors[status] || 'grey'
}

const showSnackbar = (message, color = 'success') => {
  snackbar.value = {
    show: true,
    message,
    color,
    timeout: 4000
  }
}

// Methods
const refreshScans = async () => {
  try {
    await discoveryStore.fetchScans()
    if (discoveryStore.activeScan) {
      await discoveryStore.fetchScan(discoveryStore.activeScan.id)
    }
  } catch (error) {
    showSnackbar(error.userMessage || 'Failed to refresh scans', 'error')
  }
}

const openScanDialog = async () => {
  showScanDialog.value = true
  try {
    await discoveryStore.fetchSubnets()
    if (!discoveryStore.hostNetwork) autoDetectSubnets.value = false
  } catch (error) {
    console.error('Failed to load suggested subnets:', error)
  }
}

const closeScanDialog = () => {
  showScanDialog.value = false
  autoDetectSubnets.value = true
  selectedSubnets.value = []
}

const startScan = async () => {
  if (!autoDetectSubnets.value) {
    const validation = rules.subnetList(selectedSubnets.value)
    if (validation !== true) {
      showSnackbar(validation, 'error')
      return
    }
  }

  try {
    await discoveryStore.startScan(autoDetectSubnets.value ? null : selectedSubnets.value)
    showSnackbar('Discovery scan started', 'success')
    closeScanDialog()
  } catch (error) {
    if (error.statusCode === 409) {
      showSnackbar(error.userMessage || 'A discovery scan is already running', 'warning')
    } else {
      showSnackbar(error.userMessage || 'Failed to start discovery scan', 'error')
    }
  }
}

const viewScan = async (scan) => {
  try {
    await discoveryStore.fetchScan(scan.id)
  } catch (error) {
    showSnackbar(error.userMessage || 'Failed to load scan results', 'error')
  }
}

const confirmDeleteScan = (scan) => {
  scanToDelete.value = scan
  showDeleteDialog.value = true
}

const deleteScan = async () => {
  if (!scanToDelete.value) return

  deleting.value = true
  try {
    await discoveryStore.deleteScan(scanToDelete.value.id)
    showSnackbar('Scan deleted', 'success')
    showDeleteDialog.value = false
    scanToDelete.value = null
  } catch (error) {
    showSnackbar(error.userMessage || 'Failed to delete scan', 'error')
  } finally {
    deleting.value = false
  }
}

// Watch: add hosts that aren't network gear as watched devices (ping only).
// Only hosts not yet in the inventory can be picked.
const watchSelection = ref([])
const showWatchDialog = ref(false)
const watchTargets = ref([])
const canWatch = (item) => item.status === 'new' && !item.existingDeviceId
const selectedHosts = computed(() =>
  discoveryStore.discoveredDevices.filter((d) => watchSelection.value.includes(d.id) && canWatch(d))
)
const openWatchDialog = (hosts) => {
  watchTargets.value = hosts
  showWatchDialog.value = true
}
const onWatched = ({ failed = [] }) => {
  const failedIds = new Set(failed.map((f) => f.id))
  for (const host of watchTargets.value) {
    if (!failedIds.has(host.id)) discoveryStore.markDeviceStatus(host.id, 'imported')
  }
  watchSelection.value = []
  watchTargets.value = []
}

// A check on a scanned host: on the watched device it already is, else on its address.
const showCheckDialog = ref(false)
const checkSeed = ref(null)
const openCheckDialog = (item) => {
  const inv = item.inventory
  const onWatched = inv?.watched && inv.match === 'same'
  checkSeed.value = onWatched
    ? { deviceId: inv.id, name: inv.name, openPorts: item.openPorts }
    : { host: item.ipAddress, name: item.hostname || '', openPorts: item.openPorts }
  showCheckDialog.value = true
}
const onCheckSaved = (row) => showSnackbar(`Added the check ${row.name}`)

const openImportDialog = (device) => {
  importTarget.value = device
  showImportDialog.value = true
}

const onImported = (response) => {
  showSnackbar(
    response.merged
      ? 'Scan data merged into existing device'
      : 'Device imported successfully',
    'success'
  )
  importTarget.value = null
}

const ignoreDevice = async (device) => {
  ignoringId.value = device.id
  try {
    await discoveryStore.ignoreDevice(device.id)
    showSnackbar('Device ignored', 'success')
  } catch (error) {
    showSnackbar(error.userMessage || 'Failed to ignore device', 'error')
  } finally {
    ignoringId.value = null
  }
}

// Initialize
onMounted(async () => {
  try {
    const scans = await discoveryStore.fetchScans()

    // Auto-load the most recent completed scan's results
    const latestCompleted = scans.find(scan => scan.status === 'completed')
    if (latestCompleted && !discoveryStore.activeScan) {
      await discoveryStore.fetchScan(latestCompleted.id)
    }
  } catch (error) {
    console.error('Failed to initialize discovery view:', error)
  }
})
</script>

<style scoped>
.device-discovery-view {
  background-color: rgb(var(--v-theme-background));
  min-height: 100vh;
}

.results-search {
  max-width: 300px;
}

/* Phones: the filter toggle spans the width in three equal parts, the search
   takes its own line. */
@media (max-width: 599.98px) {
  .results-filter {
    width: 100%;
  }

  .results-filter .v-btn {
    flex: 1 1 0;
    min-width: 0;
    padding-inline: 4px;
    text-transform: none;
    letter-spacing: normal;
  }

  .results-search {
    max-width: none;
    flex: 1 1 100%;
  }
}
</style>
