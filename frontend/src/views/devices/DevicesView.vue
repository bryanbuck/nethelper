<template>
  <div class="devices-view">
    <v-container fluid class="pa-4">
      <!-- Header Section -->
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-6">
        <div>
          <h1 class="text-h4 font-weight-bold mb-1">Device Management</h1>
          <p class="text-subtitle-1 text-medium-emphasis mb-0">
            Monitor and manage your network infrastructure devices
          </p>
        </div>
        
        <div class="d-flex flex-wrap align-center ga-2">
          <ActionButton
            variant="outlined"
            icon="mdi-map-search-outline"
            label="Where is…"
            title="Find a device on a switch port by MAC, IP, hostname or port label"
            @click="portSearchOpen = true"
          />
          <ActionButton
            variant="outlined"
            icon="mdi-chip"
            label="Firmware Status"
            to="/devices/firmware"
          />
          <ActionButton
            variant="outlined"
            icon="mdi-folder-multiple-outline"
            label="Groups"
            @click="groupsDialog = true"
          />
          <ActionButton
            v-if="canEdit && deviceClass === 'network'"
            color="secondary"
            icon="mdi-plus"
            label="Add Device"
            keep-label
            @click="addDevice"
          />
          <ActionButton
            v-if="canEdit && deviceClass === 'watched'"
            color="secondary"
            icon="mdi-eye-plus-outline"
            label="Watch a Device"
            keep-label
            @click="watchOpen = true"
          />
        </div>
      </div>

      <!-- Network gear (switches, APs, gateways) or watched devices (printers, IoT...: ping only) -->
      <v-btn-toggle
        :model-value="deviceClass"
        mandatory
        color="primary"
        variant="outlined"
        density="comfortable"
        class="mb-4"
        aria-label="Device class"
        @update:model-value="setDeviceClass"
      >
        <v-btn value="network" prepend-icon="mdi-lan">Network</v-btn>
        <v-btn value="watched" prepend-icon="mdi-eye-outline">Watched</v-btn>
      </v-btn-toggle>

      <template v-if="deviceClass === 'watched'">
        <WatchedDevicesPanel ref="watchedPanel" />
        <WatchDeviceDialog v-model="watchOpen" @watched="watchedPanel?.load()" />
      </template>

      <template v-else>
        <!-- Quick Stats Cards: fleet-wide counts; a click filters the table by that status -->
        <v-row class="mb-6">
          <v-col v-for="card in shownCards" :key="card.key" cols="6" :md="shownCards.length > 4 ? true : 3">
            <v-card
              :variant="isActiveCard(card) ? 'flat' : 'tonal'"
              :color="card.color"
              class="stats-card"
              link
              :aria-pressed="isActiveCard(card)"
              @click="selectStatus(card.status)"
            >
              <v-card-text class="d-flex align-center">
                <div class="flex-grow-1">
                  <div class="text-h5 font-weight-bold">{{ devicesStore.stats[card.key] }}</div>
                  <div class="text-body-2">{{ card.label }}</div>
                </div>
                <v-icon size="32">{{ isActiveCard(card) && card.status ? 'mdi-filter' : card.icon }}</v-icon>
              </v-card-text>
            </v-card>
          </v-col>
        </v-row>
      
        <!-- Likely duplicates (e.g. a device added by hand, then synced from the cloud) -->
        <v-alert
          v-if="currentDuplicate"
          type="warning"
          variant="tonal"
          icon="mdi-content-duplicate"
          class="mb-4"
        >
          <div class="font-weight-medium">
            {{ visibleDuplicates.length === 1 ? 'Possible duplicate device' : `${visibleDuplicates.length} possible duplicate devices` }}
          </div>
          <div class="text-body-2">
            {{ currentDuplicate.devices.map((d) => `"${d.name}"`).join(' and ') }} share
            {{ currentDuplicate.reason === 'mac' ? 'a MAC address' : `${currentDuplicate.reason === 'name-ip' ? 'a name and ' : ''}IP ${currentDuplicate.devices[0].ipAddress}` }}
            and are probably the same device.
          </div>
          <template #append>
            <div class="d-flex flex-wrap ga-2">
              <v-btn v-if="canEdit" variant="tonal" color="warning" size="small" @click="showMergeDialog = true">
                Review and merge
              </v-btn>
              <v-btn variant="text" size="small" @click="dismissDuplicate(currentDuplicate)">Not duplicates</v-btn>
            </div>
          </template>
        </v-alert>

        <!-- Device Table -->
        <DeviceTable
          ref="deviceTable"
          v-model:view="view"
          @edit-device="handleEditDevice"
        />

        <DeviceMergeDialog
          v-if="currentDuplicate"
          v-model="showMergeDialog"
          :devices="currentDuplicate.devices"
          @merged="onDuplicateMerged"
        />
      </template>
    </v-container>
    
    <!-- Add Device Dialog -->
    <v-dialog 
      v-model="showAddDialog" 
      max-width="600px"
      :fullscreen="$vuetify.display.xs"
      persistent
    >
      <v-card>
        <v-card-title class="text-h5">
          Add New Device
        </v-card-title>
        
        <v-card-text>
          <v-container>
            <v-row>
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="newDevice.name"
                  label="Device Name"
                  variant="outlined"
                  required
                  :rules="[rules.required]"
                />
              </v-col>
              
              <v-col cols="12" sm="6">
                <v-select
                  v-model="newDevice.type"
                  label="Device Type"
                  :items="deviceTypes"
                  variant="outlined"
                  required
                  :rules="[rules.required]"
                />
              </v-col>

              <v-col cols="12" sm="6">
                <v-select
                  v-model="newDevice.vendor"
                  label="Vendor"
                  :items="vendorOptions"
                  variant="outlined"
                  @update:model-value="newDevice.platform = null"
                />
              </v-col>

              <v-col cols="12" sm="6">
                <v-select
                  v-model="newDevice.platform"
                  label="Platform"
                  :items="platformOptions(newDevice.vendor)"
                  variant="outlined"
                  clearable
                  hint="OS family; leave blank to detect from the model"
                  persistent-hint
                />
              </v-col>
              
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="newDevice.ipAddress"
                  label="IP Address"
                  variant="outlined"
                  required
                  :rules="[rules.required, rules.ipAddress]"
                  hint="Required for device API queries"
                  persistent-hint
                />
              </v-col>

              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="newDevice.macAddress"
                  label="MAC Address"
                  variant="outlined"
                  :rules="[rules.macAddress]"
                />
              </v-col>

              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="newDevice.location"
                  label="Location"
                  variant="outlined"
                  hint="Optional"
                  persistent-hint
                />
              </v-col>

              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="newDevice.serialNumber"
                  label="Serial Number"
                  variant="outlined"
                  hint="Optional"
                  persistent-hint
                />
              </v-col>
              
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="newDevice.model"
                  label="Model"
                  variant="outlined"
                />
              </v-col>

              <v-col cols="12" sm="6">
                <v-select
                  v-model="newDevice.managementMode"
                  :items="managementModeOptions"
                  label="Management Mode"
                  variant="outlined"
                  hint="How NetHelper reaches this device"
                  persistent-hint
                />
              </v-col>

              <v-col v-if="newDevice.managementMode === 'cloud'" cols="12" sm="6">
                <v-select
                  v-model="newDevice.cloudIntegrationId"
                  :items="cloudIntegrationOptions"
                  label="Cloud Integration"
                  variant="outlined"
                  clearable
                  hint="Which cloud platform manages this device"
                  persistent-hint
                />
              </v-col>

              <v-col cols="12" sm="6">
                <DeviceCredentialSelect
                  v-model="newDevice.apiCredentialId"
                  :device-type="newDevice.type"
                  label="Device Credential"
                  clearable
                  :loading="loadingCredentials"
                  :hint="newDevice.managementMode === 'cloud'
                    ? 'Optional: enables read-only local access (AOS-CX REST, Junos NETCONF: config backup, network map)'
                    : 'Required for direct (REST/SSH) access'"
                  persistent-hint
                />
              </v-col>
            </v-row>
          </v-container>
        </v-card-text>

        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn
            variant="text"
            @click="closeAddDialog"
          >
            Cancel
          </v-btn>
          <v-btn
            color="primary"
            variant="flat"
            :loading="saving"
            @click="saveDevice"
          >
            Add Device
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <DeviceGroupsDialog v-model="groupsDialog" @show-devices="setFilter('group', $event)" />
    <PortSearchDialog v-model="portSearchOpen" />

    <DeviceEditDialog
      v-model="showEditDialog"
      :device="editingDevice"
    />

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
import { ref, computed, watch, onMounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import DeviceMergeDialog from '@/components/devices/DeviceMergeDialog.vue'
import { useRoute, useRouter } from 'vue-router'
import { useDevicesStore } from '@/stores/devices'
import { useSettingsStore } from '@/stores/settings'
import { useWebSocket } from '@/composables/useWebSocket'
import WatchedDevicesPanel from '@/components/devices/WatchedDevicesPanel.vue'
import WatchDeviceDialog from '@/components/devices/WatchDeviceDialog.vue'
import DeviceTable from '@/components/devices/DeviceTable.vue'
import DeviceEditDialog from '@/components/devices/DeviceEditDialog.vue'
import DeviceCredentialSelect from '@/components/devices/DeviceCredentialSelect.vue'
import DeviceGroupsDialog from '@/components/devices/DeviceGroupsDialog.vue'
import PortSearchDialog from '@/components/devices/PortSearchDialog.vue'
import ActionButton from '@/components/common/ActionButton.vue'
import { vendorOptions, platformOptions } from '@/models/vendors'
import { useDeviceForm, deviceTypes, managementModeOptions, deviceFormRules as rules } from '@/composables/useDeviceForm'
import {
  defaultView, normalizeView, viewFromQuery, viewToQuery, hasViewQuery, otherQuery, sameView,
  readLastView, writeLastView,
  readLastClass,
  writeLastClass,
  classForQuery
} from '@/models/device-view'
import { WATCHED_VIEW_QUERY_KEYS } from '@/models/watched-view'

const route = useRoute()
const router = useRouter()
const devicesStore = useDevicesStore()
const settingsStore = useSettingsStore()
// Keeps the shared socket open while this page is mounted
useWebSocket()
const authStore = useAuthStore()
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

// Possible duplicates, one group at a time. "Not duplicates" is remembered per
// browser (a convenience; the server re-reports the group elsewhere).
const DISMISSED_KEY = 'nethelper.dismissedDuplicates'
const readDismissed = () => {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]')
  } catch {
    return []
  }
}
const dismissedDuplicates = ref(readDismissed())
const visibleDuplicates = computed(() =>
  (devicesStore.duplicateGroups || []).filter((g) => !dismissedDuplicates.value.includes(g.key))
)
const currentDuplicate = computed(() => visibleDuplicates.value[0] || null)
const showMergeDialog = ref(false)
const deviceTable = ref(null)

const dismissDuplicate = (group) => {
  dismissedDuplicates.value = [...dismissedDuplicates.value, group.key]
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissedDuplicates.value))
  } catch {
    // Storage unavailable: dismissed for this visit only.
  }
}

const onDuplicateMerged = () => {
  showMergeDialog.value = false
  deviceTable.value?.refreshTable?.()
}

// Credentials state
const loadingCredentials = ref(false)

// Component state
const showAddDialog = ref(false)
const showEditDialog = ref(false)
const saving = ref(false)
const { cloudIntegrationOptions } = useDeviceForm()
const newDevice = ref({
  name: '',
  type: '',
  vendor: 'aruba',
  platform: null,
  ipAddress: '',
  macAddress: '',
  location: '',
  serialNumber: '',
  model: '',
  managementMode: 'direct',
  cloudIntegrationId: null,
  apiCredentialId: null
})
const editingDevice = ref(null)

const snackbar = ref({
  show: false,
  message: '',
  color: 'success',
  timeout: 4000
})

// Methods
const addDevice = async () => {
  if (settingsStore.apiCredentials.length === 0) {
    loadingCredentials.value = true
    try {
      await settingsStore.fetchApiCredentials()
    } catch (error) {
      console.error('Failed to load API credentials:', error)
    } finally {
      loadingCredentials.value = false
    }
  }
  showAddDialog.value = true
}

const closeAddDialog = () => {
  showAddDialog.value = false
  newDevice.value = {
    name: '',
    type: '',
    vendor: 'aruba',
    platform: null,
    ipAddress: '',
    macAddress: '',
    location: '',
    serialNumber: '',
    model: '',
    managementMode: 'direct',
    cloudIntegrationId: null,
    apiCredentialId: null
  }
}

const saveDevice = async () => {
  // Validate required fields
  if (!newDevice.value.name || !newDevice.value.type || !newDevice.value.ipAddress) {
    showSnackbar('Please fill in all required fields', 'error')
    return
  }

  saving.value = true

  try {
    const isCloud = newDevice.value.managementMode === 'cloud'

    // Prepare device data for backend
    const deviceData = {
      name: newDevice.value.name,
      type: newDevice.value.type,
      vendor: newDevice.value.vendor || 'aruba',
      platform: newDevice.value.platform || null,
      ipAddress: newDevice.value.ipAddress, // Required
      macAddress: newDevice.value.macAddress || undefined, // optional; never invent one
      location: newDevice.value.location || null,
      serial: newDevice.value.serialNumber?.trim() || null, // optional; blank is stored as no serial
      model: newDevice.value.model || '',
      managementMode: newDevice.value.managementMode || 'direct',
      cloudIntegrationId: isCloud ? (newDevice.value.cloudIntegrationId || null) : null,
      // Kept for cloud devices too: read-only local access (AOS-CX config
      // backup, live state) uses it. Writes still go through the provider.
      apiCredentialId: newDevice.value.apiCredentialId || null
    }

    // Create device via API
    await devicesStore.createDevice(deviceData)

    showSnackbar('Device added successfully', 'success')
    closeAddDialog()

  } catch (error) {
    console.error('Failed to add device:', error)
    const errorMessage = error.userMessage || error.message || 'Failed to add device'
    showSnackbar(errorMessage, 'error')
  } finally {
    saving.value = false
  }
}

const showSnackbar = (message, color = 'success') => {
  snackbar.value = {
    show: true,
    message,
    color,
    timeout: 4000
  }
}

// Handle edit device event from DeviceTable
const handleEditDevice = (device) => {
  editingDevice.value = device
  showEditDialog.value = true
}

// The table's view (filters, search, sort, page, page size), owned here. It
// lives in the URL, so a reload, back/forward or a shared link shows the same
// list, and is remembered per user in this browser: opening a bare /devices
// (the nav item, coming back from a device) restores the last one. Clear
// Filters is how to get the unfiltered list back.
const userId = authStore.user?.id || null
const initialView = () => {
  // With ?class=watched the view keys on the URL are the Watched list's
  if (route.query.class !== 'watched' && hasViewQuery(route.query)) return viewFromQuery(route.query)
  return readLastView(userId) || defaultView()
}
const view = ref(initialView())

const syncUrl = (v) => {
  // A bare /devices reopens the class the user was last on (this session)
  const wanted = classForQuery(route.query, readLastClass(userId))
  writeLastClass(userId, wanted)
  // The Watched list owns the URL while it shows (WatchedDevicesPanel.vue)
  const query = wanted === 'watched'
    ? { ...route.query, class: 'watched' }
    : { ...otherQuery(route.query), ...viewToQuery(v) }
  if (wanted !== 'watched') delete query.class
  if (JSON.stringify(query) !== JSON.stringify(route.query)) router.replace({ query })
}
// Immediate: a view that came from a link becomes the remembered one too
watch(view, (v) => {
  writeLastView(userId, v)
  syncUrl(v)
}, { immediate: true })
// Follow the URL when it changes under us: back/forward, a dashboard card's
// ?status= link (that replaces the whole view). A bare /devices keeps the view.
watch(() => route.query, (query) => {
  if (route.path !== '/devices' || query.class === 'watched') return
  if (!hasViewQuery(query)) {
    syncUrl(view.value)
    return
  }
  const next = viewFromQuery(query)
  if (!sameView(next, view.value)) view.value = next
})

// Which class of devices the page lists: network gear (the default) or
// watched devices (?class=watched). Not part of the table's view: the two
// lists have their own filters.
const deviceClass = computed(() => (route.query.class === 'watched' ? 'watched' : 'network'))
const setDeviceClass = (value) => {
  if (value === deviceClass.value) return
  writeLastClass(userId, value)
  // Each list writes its own view keys; the other list's go
  const base = Object.fromEntries(Object.entries(otherQuery(route.query))
    .filter(([k]) => k !== 'class' && !WATCHED_VIEW_QUERY_KEYS.includes(k)))
  const query = value === 'watched' ? { ...base, class: 'watched' } : { ...base, ...viewToQuery(view.value) }
  router.replace({ query })
}
const watchOpen = ref(false)
const watchedPanel = ref(null)

// The status filter's values (several may be picked in the table)
const statusFilter = computed(() => view.value.filters.status || [])
// Sets one filter to one value (normalizeView makes it a list), or clears it
const setFilter = (key, value) => {
  view.value = normalizeView({ ...view.value, filters: { ...view.value.filters, [key]: value || null }, page: 1 })
}

const statCards = [
  { key: 'online', status: 'online', label: 'Online Devices', color: 'success', icon: 'mdi-check-circle' },
  { key: 'offline', status: 'offline', label: 'Offline Devices', color: 'error', icon: 'mdi-close-circle' },
  { key: 'warning', status: 'warning', label: 'Warning Devices', color: 'warning', icon: 'mdi-alert-circle' },
  { key: 'unknown', status: 'unknown', label: 'Unknown Status', color: 'grey', icon: 'mdi-help-circle' },
  { key: 'total', status: null, label: 'Total Devices', color: 'primary', icon: 'mdi-devices' }
]

// A card is lit while its status is among the picked ones
const isActiveCard = (card) => card.status !== null && statusFilter.value.includes(card.status)

// Unknown (never observed) shows only while there is something in it
const shownCards = computed(() => statCards.filter((card) =>
  card.key !== 'unknown' || devicesStore.stats.unknown > 0 || isActiveCard(card)))

// A card shows only its status; clicking it again when it is the only one
// picked (or Total) clears the status filter
const selectStatus = (status) => {
  const only = statusFilter.value.length === 1 && statusFilter.value[0] === status
  setFilter('status', status && !only ? status : null)
}

// The Groups dialog's "Show devices" sets the group filter (<id> or 'none')
const groupsDialog = ref(false)
const portSearchOpen = ref(false)

// Initialize
onMounted(() => {
  devicesStore.fetchDuplicates().catch(() => {})
  // Needed by the cloud-integration selector in the add/edit dialogs.
  settingsStore.fetchCloudIntegrations().catch((error) => {
    console.error('Failed to load cloud integrations:', error)
  })
})
</script>

<style scoped>
.devices-view {
  background-color: rgb(var(--v-theme-background));
  min-height: 100vh;
}

.stats-card {
  transition: all 0.3s ease;
}

.stats-card:hover {
  transform: translateY(-1px);
}

/* Style the snackbar action button to be bold and match notification text color */
.snackbar-action-btn {
  font-weight: bold !important;
  opacity: 1 !important;
}
</style>