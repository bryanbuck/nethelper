<template>
  <div class="device-table">
    <!-- WebSocket Disconnection Warning -->
    <v-alert
      v-if="!wsConnected && !wsConnecting"
      type="warning"
      variant="tonal"
      density="compact"
      class="mb-4"
      closable
    >
      <div class="d-flex align-center">
        <v-icon start>mdi-wifi-off</v-icon>
        <div>
          <strong>Real-time updates paused</strong>
          <span class="text-caption ml-2">- Attempting to reconnect...</span>
        </div>
      </div>
    </v-alert>

    <v-card elevation="2" class="device-table-card">
      <v-card-title ref="toolbar" class="table-title d-flex align-center justify-space-between ga-2">
        <div v-if="!tightToolbar" class="table-heading d-flex align-center">
          <v-icon class="mr-2" color="primary">mdi-devices</v-icon>
          Network Devices
          <v-chip 
            v-if="devicesStore.pagination.total > 0" 
            class="ml-2" 
            size="small" 
            variant="outlined"
          >
            {{ devicesStore.pagination.total }} devices
          </v-chip>
          <v-chip
            v-if="currentSaved"
            class="saved-chip ml-2"
            :title="currentSaved.name"
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-bookmark"
          >
            <span class="text-truncate">{{ currentSaved.name }}</span>
          </v-chip>
        </div>
        
        <div class="table-toolbar d-flex align-center ga-2" :class="{ tight: tightToolbar }">
          <v-text-field
            v-model="searchInput"
            density="compact"
            variant="outlined"
            hide-details
            :placeholder="searchPlaceholder"
            aria-label="Search devices"
            prepend-inner-icon="mdi-magnify"
            class="table-search"
            clearable
            @update:model-value="onSearchInput"
            @click:clear="commitSearch"
          />
          
          <ActionButton
            v-if="canEdit"
            color="primary"
            icon="mdi-sync"
            :compact="compactToolbar"
            label="Sync"
            :loading="devicesStore.loading"
            @click="syncDevices"
          />
          
          <!-- Filter adds a field; once anything is filtered it becomes Clear
               (more fields come from the bar's "Add filter") -->
          <ActionButton
            v-if="hasFilters"
            variant="outlined"
            icon="mdi-filter-remove"
            :compact="compactToolbar"
            label="Clear"
            @click="clearFilters"
          />
          <v-menu v-else>
            <template #activator="{ props }">
              <ActionButton
                variant="outlined"
                icon="mdi-filter-plus"
                :compact="compactToolbar"
                label="Filter"
                v-bind="props"
              />
            </template>
            <v-list density="compact">
              <v-list-item
                v-for="f in addableFilters"
                :key="f.key"
                :prepend-icon="f.icon"
                :title="f.label"
                @click="addFilter(f.key)"
              />
            </v-list>
          </v-menu>

          <DeviceSavedFiltersMenu
            :view="view"
            :compact="compactToolbar"
            :describe="describeView"
            @apply="applySaved"
          />

          <v-menu>
            <template #activator="{ props }">
              <ActionButton
                variant="outlined"
                icon="mdi-dots-vertical"
                :compact="compactToolbar"
                label="Actions"
                v-bind="props"
              />
            </template>
            <v-list>
              <v-list-item
                prepend-icon="mdi-export"
                title="Export CSV"
                subtitle="Every device matching the search and filters"
                :disabled="exporting"
                @click="exportToCsv"
              />
              <v-list-item
                prepend-icon="mdi-refresh"
                title="Refresh Table"
                @click="refreshTable"
              />
            </v-list>
          </v-menu>
        </div>
      </v-card-title>
      
      <v-divider></v-divider>

      <!-- Error Alert -->
      <!-- Rate limited: keep the rows already shown and retry when allowed -->
      <v-alert
        v-if="devicesStore.error?.type === 'RATE_LIMIT'"
        type="warning"
        variant="tonal"
        class="ma-4"
      >
        <v-alert-title>Too many requests</v-alert-title>
        <div class="mt-1">
          {{ devicesStore.error.userMessage }}
          {{ devicesStore.devices.length ? 'The list below is from the last successful load.' : '' }}
          <template v-if="rateLimitRetryAt">Retrying automatically.</template>
        </div>
        <template #append>
          <v-btn variant="text" size="small" prepend-icon="mdi-refresh" @click="retryLoad">Retry now</v-btn>
        </template>
      </v-alert>

      <v-alert
        v-else-if="devicesStore.error"
        type="error"
        variant="tonal"
        closable
        class="ma-4"
        @click:close="devicesStore.clearError()"
      >
        <v-alert-title class="d-flex align-center">
          <v-icon class="mr-2">mdi-alert-circle</v-icon>
          {{ getErrorTitle(devicesStore.error) }}
        </v-alert-title>
        <div class="mt-2">
          {{ devicesStore.error.userMessage || devicesStore.error.message }}
        </div>
        <div v-if="devicesStore.error.type === 'NETWORK' || devicesStore.error.type === 'CONNECTION'" class="mt-3">
          <v-btn
            color="white"
            variant="outlined"
            size="small"
            prepend-icon="mdi-refresh"
            @click="retryLoad"
          >
            Retry Connection
          </v-btn>
        </div>
      </v-alert>

      <!-- Filters: only the fields in use (or just added), plus "Add filter" -->
      <v-expand-transition>
        <div v-if="shownFilterKeys.length">
          <div class="filter-bar d-flex flex-wrap align-center ga-2 px-4 py-2">
            <template v-for="f in shownFilterDefs" :key="f.key">
              <v-combobox
                v-if="f.key === 'location'"
                :ref="setLocationField"
                v-model:menu="filterMenus.location"
                :model-value="filters.location"
                label="Location"
                :items="locationOptions"
                v-bind="filterFieldProps"
                @update:model-value="setFilter('location', $event)"
                @update:focused="onLocationFocus"
              />

              <!-- A list filter: any of the picked values matches -->
              <v-select
                v-else
                v-model:menu="filterMenus[f.key]"
                :model-value="filters[f.key] || []"
                :label="f.label"
                :items="filterOptions[f.key]"
                multiple
                v-bind="filterFieldProps"
                @update:model-value="setFilter(f.key, $event)"
              >
                <!-- One line: as many values as fit, then "+N"; every value on hover.
                     Later selections render nothing (their boxes are hidden in CSS). -->
                <template #selection="{ index }">
                  <FilterValueSummary
                    v-if="index === 0"
                    :items="pickedValues(f.key)"
                    :chips="f.key === 'status'"
                  />
                </template>
              </v-select>
            </template>

            <v-menu v-if="addableFilters.length">
              <template #activator="{ props }">
                <v-btn
                  v-bind="props"
                  variant="tonal"
                  size="small"
                  prepend-icon="mdi-plus"
                >
                  Add filter
                </v-btn>
              </template>
              <v-list density="compact">
                <v-list-item
                  v-for="f in addableFilters"
                  :key="f.key"
                  :prepend-icon="f.icon"
                  :title="f.label"
                  @click="addFilter(f.key)"
                />
              </v-list>
            </v-menu>
          </div>
          <v-divider></v-divider>
        </div>
      </v-expand-transition>

      <!-- Bulk Actions Bar: above the table, pinned under the app bar while the page scrolls -->
      <v-slide-y-transition>
        <v-card-actions v-if="selectedItems.length > 0" class="bulk-actions-bar">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 w-100">
            <div class="d-flex align-center">
              <v-icon class="mr-2" color="primary">mdi-checkbox-marked</v-icon>
              <span class="font-weight-medium">{{ selectedItems.length }} devices selected</span>
            </div>
            
            <div class="d-flex flex-wrap align-center ga-2">
              <v-btn
                v-if="canEdit"
                variant="outlined"
                size="small"
                prepend-icon="mdi-backup-restore"
                :loading="bulkBackupBusy"
                @click="bulkBackup"
              >
                Back Up
              </v-btn>
              <v-menu v-if="canEdit">
                <template #activator="{ props }">
                  <v-btn
                    v-bind="props"
                    variant="outlined"
                    size="small"
                    prepend-icon="mdi-access-point"
                    :loading="bulkLiveBusy"
                  >
                    Live Monitoring
                  </v-btn>
                </template>
                <v-list density="compact">
                  <v-list-item prepend-icon="mdi-access-point" title="Turn on" @click="bulkLiveMonitoring(true)" />
                  <v-list-item prepend-icon="mdi-access-point-off" title="Turn off" @click="bulkLiveMonitoring(false)" />
                </v-list>
              </v-menu>
              <v-menu v-if="canEdit">
                <template #activator="{ props }">
                  <v-btn
                    v-bind="props"
                    variant="outlined"
                    size="small"
                    prepend-icon="mdi-lan-check"
                    :loading="bulkPingBusy"
                  >
                    Ping
                  </v-btn>
                </template>
                <v-list density="compact">
                  <v-list-item
                    prepend-icon="mdi-lan-check"
                    title="Ping these devices"
                    @click="bulkPing(true)"
                  />
                  <v-list-item
                    prepend-icon="mdi-lan-pending"
                    title="Stop pinging"
                    subtitle="Status from the cloud only"
                    @click="bulkPing(false)"
                  />
                </v-list>
              </v-menu>
              <OfflineAckMenu v-if="canEdit" :device-ids="selectedItems" />
              <v-btn
                v-if="canEdit"
                variant="outlined"
                size="small"
                prepend-icon="mdi-key-variant"
                @click="credentialDialog = true"
              >
                Credential
              </v-btn>
              <v-btn
                v-if="canEdit"
                variant="outlined"
                size="small"
                prepend-icon="mdi-folder-plus-outline"
                @click="groupDialog = true"
              >
                Group
              </v-btn>
              <v-btn
                v-if="canEdit && selectedItems.length >= 2"
                variant="outlined"
                size="small"
                prepend-icon="mdi-call-merge"
                :loading="mergeLoading"
                @click="openMerge"
              >
                Merge
              </v-btn>
              <v-btn
                variant="outlined"
                size="small"
                prepend-icon="mdi-download"
                :loading="exporting"
                @click="exportSelected"
              >
                Export Selected
              </v-btn>
              <v-btn
                variant="text"
                size="small"
                @click="selectedItems = []"
              >
                Clear Selection
              </v-btn>
            </div>
          </div>
        </v-card-actions>
      </v-slide-y-transition>

      <!-- Data Table -->
      <v-data-table-server
        v-model="selectedItems"
        :page="view.page"
        :items-per-page="view.itemsPerPage"
        :sort-by="view.sortBy"
        :headers="shownHeaders"
        :items="devicesStore.devices"
        :items-length="devicesStore.pagination.total"
        :loading="devicesStore.tableLoading"
        item-value="id"
        show-select
        class="device-data-table"
        @update:page="updateView({ page: $event })"
        @update:items-per-page="updateView({ itemsPerPage: $event, page: 1 })"
        @update:sort-by="updateView({ sortBy: $event, page: 1 })"
        @click:row="handleRowClick"
      >
        <template #item.name="{ item }">
          <div class="d-flex align-center">
            <v-avatar 
              :color="deviceTypeInfo(item.type).color" 
              size="32" 
              class="mr-3"
            >
              <v-icon :icon="deviceTypeInfo(item.type).icon" color="white" size="small"></v-icon>
            </v-avatar>
            <div>
              <div class="font-weight-medium">
                {{ item.name }}
                <v-tooltip v-if="item.liveMonitoring" location="top">
                  <template #activator="{ props }">
                    <v-icon v-bind="props" icon="mdi-access-point" size="x-small" color="primary" class="ml-1" />
                  </template>
                  Live monitoring: link and PoE changes are recorded
                </v-tooltip>
              </div>
              <div class="text-caption text-medium-emphasis">{{ item.model }}</div>
            </div>
          </div>
        </template>
        
        <template #item.status="{ item }">
          <v-tooltip location="bottom">
            <template #activator="{ props }">
              <v-chip
                v-bind="props"
                :color="getStatusColor(displayStatus(item))"
                size="small"
                variant="flat"
              >
                <v-icon
                  start
                  :icon="getStatusIcon(displayStatus(item))"
                  size="small"
                ></v-icon>
                {{ displayStatus(item) }}
              </v-chip>
            </template>
            <div class="text-caption">
              <div v-if="item.pingEnabled === false" class="mb-1">
                Not pinged: ping is turned off for this device{{ item.managementMode === 'cloud' ? `, so its status is ${cloudPlaneName(item)}'s` : '' }}.
              </div>
              <div v-else-if="unreachableFromHere(item)" class="mb-1">
                {{ cloudPlaneName(item) }} reports it online, but it doesn't answer ping from NetHelper
                (no route, or ICMP filtered).
              </div>
              <div v-else-if="answersPingButCloudOffline(item)" class="mb-1">
                {{ cloudPlaneName(item) }} reports it offline, but its address answers ping
                (another device may now use this IP).
              </div>
              <div v-if="item.pingLastChecked">
                <strong>Ping Status:</strong> {{ item.pingStatus || 'unknown' }}<br>
                <strong v-if="item.managementMode === 'cloud'">Cloud Status:</strong>
                <template v-if="item.managementMode === 'cloud'"> {{ item.cloudStatus }}<br></template>
                <strong>Last Checked:</strong> {{ formatLastSeen(item.pingLastChecked) }}<br>
                <span v-if="item.pingResponseTime">
                  <strong>Response Time:</strong> {{ item.pingResponseTime }}ms
                </span>
              </div>
              <div v-else>
                Status based on network reachability
              </div>
            </div>
          </v-tooltip>
        </template>
        
        <template #item.type="{ item }">
          <div class="d-flex align-center">
            <v-icon
              :color="deviceTypeInfo(item.type).color"
              :icon="deviceTypeInfo(item.type).icon"
              size="small"
              class="mr-2"
            ></v-icon>
            {{ deviceTypeInfo(item.type).label }}
          </div>
        </template>

        <template #item.managementMode="{ item }">
          <div class="d-flex align-center">
            <v-chip
              :color="getManagementChip(item).color"
              size="small"
              :variant="getManagementChip(item).variant"
              :title="getManagementChip(item).title"
            >
              <v-icon
                start
                :icon="getManagementChip(item).icon"
                size="x-small"
              ></v-icon>
              {{ getManagementChip(item).label }}
              <v-icon v-if="getManagementChip(item).unverified" end icon="mdi-help-circle-outline" size="x-small" />
            </v-chip>
            <v-tooltip v-if="getManagementMismatch(item)" location="top">
              <template #activator="{ props }">
                <v-icon
                  v-bind="props"
                  color="warning"
                  size="small"
                  class="ml-1"
                >
                  mdi-alert
                </v-icon>
              </template>
              <span>{{ getManagementMismatch(item) }}</span>
            </v-tooltip>
          </div>
        </template>

        <template #item.cloudStatus="{ item }">
          <v-tooltip location="bottom">
            <template #activator="{ props }">
              <v-chip
                v-if="item.managementMode === 'cloud' && item.cloudStatus"
                v-bind="props"
                :color="getStatusColor(item.cloudStatus)"
                size="small"
                variant="tonal"
              >
                <v-icon
                  start
                  :icon="getStatusIcon(item.cloudStatus)"
                  size="x-small"
                ></v-icon>
                {{ item.cloudStatus }}
              </v-chip>
              <span v-else class="text-caption text-medium-emphasis">
                N/A
              </span>
            </template>
            <div class="text-caption">
              <div v-if="item.managementMode !== 'cloud'">
                Managed directly: no cloud platform reports on it
              </div>
              <div v-else-if="item.cloudStatus">
                <strong>{{ cloudPlaneName(item) }} Status:</strong> {{ item.cloudStatus }}<br>
                <span v-if="item.lastSeen">
                  <strong>Last Updated:</strong> {{ formatLastSeen(item.lastSeen) }}
                </span>
              </div>
              <div v-else>
                Not synced from a cloud platform yet
              </div>
            </div>
          </v-tooltip>
        </template>

        <template #item.apiStatus="{ item }">
          <ConnectionStatusBadge
            :status="getApiConnectionStatus(item)"
            :last-tested="item.apiLastTested"
            :response-time="item.apiResponseTime"
            :error-message="item.apiError"
          />
        </template>

        <template #item.lastSeen="{ item }">
          <div class="text-body-2">{{ formatLastSeen(item.lastSeen) }}</div>
        </template>
        
        <template #item.actions="{ item }">
          <v-btn
            variant="text"
            size="small"
            icon="mdi-eye"
            @click.stop="viewDevice(item)"
          ></v-btn>
          <v-btn
            v-if="canEdit"
            variant="text"
            size="small"
            icon="mdi-pencil"
            @click.stop="editDevice(item)"
          ></v-btn>
          <v-menu v-if="authStore.isAdmin">
            <template #activator="{ props }">
              <v-btn
                variant="text"
                size="small"
                icon="mdi-dots-vertical"
                v-bind="props"
                @click.stop
              ></v-btn>
            </template>
            <v-list>
              <v-list-item
                prepend-icon="mdi-delete"
                title="Remove"
                class="text-error"
                @click="confirmRemove(item)"
              />
            </v-list>
          </v-menu>
        </template>
        
        <template #loading>
          <v-skeleton-loader type="table-row@10"></v-skeleton-loader>
        </template>
        
        <template #no-data>
          <div class="text-center pa-8">
            <v-icon size="64" color="grey-lighten-1" class="mb-4">
              mdi-server-off
            </v-icon>
            <div class="text-h6 mb-2">No devices found</div>
            <div class="text-body-2 text-medium-emphasis mb-4">
              Try adjusting your search or filters
            </div>
            <v-btn color="primary" @click="clearAll">
              Clear Search and Filters
            </v-btn>
          </div>
        </template>
      </v-data-table-server>
    </v-card>

    <DeviceMergeDialog
      v-model="mergeDialog"
      :devices="mergeCandidates"
      @merged="onMerged"
    />

    <v-dialog v-model="removeDialog" max-width="480">
      <v-card>
        <v-card-title>Remove device</v-card-title>
        <v-card-text>
          Remove <strong>{{ removeTarget?.name }}</strong> from the inventory? Its events,
          alerts and topology links are deleted with it; config backups and automation run
          history are kept.
          <div v-if="removeTarget?.managementMode === 'cloud'" class="mt-2">
            It is synced from {{ cloudPlaneName(removeTarget) }}, so the next sync adds it again
            unless it is removed there too.
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="removeDialog = false">Cancel</v-btn>
          <v-btn color="error" :loading="removing" @click="doRemove">Remove</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <DeviceCredentialDialog
      v-model="credentialDialog"
      :device-ids="selectedItems"
      @assigned="refreshTable"
    />

    <DeviceGroupMembershipDialog
      v-model="groupDialog"
      :device-ids="selectedItems"
      @changed="refreshTable"
    />
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useDisplay } from 'vuetify'
import { useDevicesStore } from '@/stores/devices'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import deviceService from '@/services/device.service'
import { useWebSocket } from '@/composables/useWebSocket'
import { useElementWidth } from '@/composables/useElementWidth'
import { usePhoneColumns } from '@/composables/usePhoneColumns'
import { timeAgo } from '@/models/activity'
import { debounce } from 'lodash-es'
import ConnectionStatusBadge from './ConnectionStatusBadge.vue'
import DeviceMergeDialog from './DeviceMergeDialog.vue'
import OfflineAckMenu from './OfflineAckMenu.vue'
import DeviceCredentialDialog from './DeviceCredentialDialog.vue'
import DeviceGroupMembershipDialog from './DeviceGroupMembershipDialog.vue'
import { useGroupsStore } from '@/stores/groups'
import { useBackupsStore } from '@/stores/backups'
import { cloudProviderLabel, platformOptions } from '@/models/vendors'
import { unreachableFromHere, answersPingButCloudOffline, displayStatus, DeviceTypeInfo, deviceTypeInfo } from '@/models/Device'
import { VendorInfo, PlatformInfo } from '@/models/vendors'
import { toCsv, downloadCsv } from '@/utils/csv'
import { useSettingsStore } from '@/stores/settings'
import ActionButton from '@/components/common/ActionButton.vue'
import DeviceSavedFiltersMenu from './DeviceSavedFiltersMenu.vue'
import FilterValueSummary from './FilterValueSummary.vue'
import { useSavedFiltersStore } from '@/stores/savedFilters'
import {
  FILTER_KEYS, CONNECTION_VALUES, NO_VALUE, ANY_VALUE, emptyFilters, normalizeView, viewToQuery, sameView
} from '@/models/device-view'

const router = useRouter()
const devicesStore = useDevicesStore()
const { connected: wsConnected, connecting: wsConnecting } = useWebSocket()

const tableProps = defineProps({
  // The whole list view, two-way (v-model:view): filters, search, sort, page
  // and page size (models/device-view.js). The Devices page owns it, keeps it
  // in the URL and remembers it; its stat cards and Groups dialog set filters.
  view: { type: Object, required: true }
})
const emit = defineEmits(['edit-device', 'update:view'])

// Component state
const selectedItems = ref([])

// The view as last emitted. Several changes can land in one tick (Vuetify's
// page-size change also resets the page) before the prop catches up, so each
// patch builds on this, not on the prop.
const view = ref(normalizeView(tableProps.view))
watch(() => tableProps.view, (next) => {
  if (!sameView(next, view.value)) view.value = normalizeView(next)
})
const filters = computed(() => view.value.filters)

const updateView = (patch) => {
  const next = normalizeView({ ...view.value, ...patch })
  if (sameView(next, view.value)) return
  view.value = next
  emit('update:view', next)
}

// Table headers
// No fixed widths: they added up past a laptop screen and squeezed cells into
// wrapping. Short values stay on one line; the name and location may wrap.
const headers = [
  {
    title: 'Device Name',
    key: 'name',
    sortable: true
  },
  {
    title: 'Type',
    key: 'type',
    cellProps: { class: 'text-no-wrap' },
    sortable: true
  },
  {
    title: 'Managed',
    key: 'managementMode',
    cellProps: { class: 'text-no-wrap' },
    sortable: true,
    tooltip: 'How NetHelper reaches this device (a cloud platform, or direct via REST/SSH)'
  },
  {
    title: 'Status',
    key: 'status',
    cellProps: { class: 'text-no-wrap' },
    sortable: true,
    tooltip: 'Network reachability status (ICMP ping)'
  },
  {
    title: 'IP Address',
    key: 'ipAddress',
    cellProps: { class: 'text-no-wrap' },
    sortable: true
  },
  {
    title: 'Location',
    key: 'location',
    sortable: true
  },
  {
    title: 'Cloud Status',
    key: 'cloudStatus',
    cellProps: { class: 'text-no-wrap' },
    sortable: true,
    tooltip: 'Status as reported by the device\'s cloud platform'
  },
  {
    title: 'API Status',
    key: 'apiStatus',
    cellProps: { class: 'text-no-wrap' },
    sortable: false,
    tooltip: 'Device API communication status'
  },
  {
    title: 'Last Seen',
    key: 'lastSeen',
    cellProps: { class: 'text-no-wrap' },
    sortable: true
  },
  {
    title: 'Actions',
    key: 'actions',
    cellProps: { class: 'text-no-wrap' },
    sortable: false,
    // Pinned to the right edge, so the row actions stay in reach when the
    // columns are wider than the screen.
    fixed: 'end',
    width: 120
  }
]

const { xs } = useDisplay()

// The toolbar stays on one row: as its card narrows the buttons lose their
// labels, then the title goes (the Network switch above says the same) and the
// search takes its room.
const LABELS_WIDTH = 1060
const TITLE_WIDTH = 680
// Room for a readable part of the saved filter's name beside the title
const SAVED_WIDTH = 250
const toolbar = ref(null)
const toolbarWidth = useElementWidth(toolbar)
const savedRoom = computed(() => (currentSaved.value ? SAVED_WIDTH : 0))
const compactToolbar = computed(() => toolbarWidth.value !== null && toolbarWidth.value - savedRoom.value < LABELS_WIDTH)
const tightToolbar = computed(() => toolbarWidth.value !== null && toolbarWidth.value - savedRoom.value < TITLE_WIDTH)
// Without the title, the search says how many devices are listed
const searchPlaceholder = computed(() => {
  const total = devicesStore.pagination.total
  return tightToolbar.value && total > 0 ? `Search ${total} devices...` : 'Search devices...'
})
// Phones: name (with model), type, status, address and actions per row; rows
// stack there, so nothing is pinned.
const shownHeaders = usePhoneColumns(
  computed(() => xs.value ? headers.map((h) => ({ ...h, fixed: undefined })) : headers),
  ['name', 'type', 'status', 'ipAddress', 'actions']
)

// Filter options
const statusOptions = [
  { title: 'Online', value: 'online' },
  { title: 'Offline', value: 'offline' },
  { title: 'Warning', value: 'warning' },
  { title: 'Maintenance', value: 'maintenance' },
  { title: 'Unknown', value: 'unknown' }
]

const typeOptions = Object.entries(DeviceTypeInfo).map(([value, info]) => ({ title: info.label, value }))

// Vendor: with Device Type, the way to pick out one vendor's APs (cloud APs
// have no platform: NetHelper never talks to their OS directly)
const vendorOptions = Object.entries(VendorInfo).map(([value, info]) => ({ title: info.label, value }))

// Platform: grouped by vendor, plus "Not set" (APs, and switches never classified)
const platformFilterOptions = [
  ...Object.entries(VendorInfo).flatMap(([vendor, info]) => {
    const platforms = platformOptions(vendor)
    return platforms.length ? [{ type: 'subheader', title: info.label }, ...platforms] : []
  }),
  { type: 'divider' },
  { title: 'Not set', value: NO_VALUE }
]

// Credential filter: 'none' / 'any' or specific credentials. "No credential"
// plus a platform, then select-all, is the quick way to link a fleet.
const settingsStore = useSettingsStore()
const credentialFilterOptions = computed(() => [
  { title: 'No credential', value: NO_VALUE },
  { title: 'Any credential', value: ANY_VALUE },
  ...(settingsStore.apiCredentials || []).map((c) => ({ title: c.name, value: c.id }))
])

// Cloud: managed directly, any cloud, or one integration by name
const cloudIntegrationTitle = (i) => `${cloudProviderLabel(i.provider)}: ${i.name}`
const cloudFilterOptions = computed(() => [
  { title: 'Managed directly', value: NO_VALUE },
  { title: 'Any cloud', value: ANY_VALUE },
  ...[...(settingsStore.cloudIntegrations || [])]
    .sort((a, b) => cloudIntegrationTitle(a).localeCompare(cloudIntegrationTitle(b)))
    .map((i) => ({ title: cloudIntegrationTitle(i), value: i.id }))
])

const integrationsLoaded = ref(false)

// Connection: the API status column (last connection test or direct session)
const connectionFilterOptions = CONNECTION_VALUES.map((value) => ({
  value,
  title: { connected: 'Connected', failed: 'Failed', untested: 'Never tested', 'no-credential': 'No credential' }[value]
}))

const monitoringFilterOptions = [
  { title: 'Ping turned off', value: 'ping-off' },
  { title: 'Always live-monitored', value: 'live' }
]

// Group filter: devices in no group, or in some groups
const groupsStore = useGroupsStore()
const groupFilterOptions = computed(() => [
  { title: 'No group', value: NO_VALUE },
  ...groupsStore.sorted.map((g) => ({ title: g.name, value: g.id }))
])

const filterOptions = computed(() => ({
  status: statusOptions,
  type: typeOptions,
  vendor: vendorOptions,
  platform: platformFilterOptions,
  cloud: cloudFilterOptions.value,
  connection: connectionFilterOptions,
  monitoring: monitoringFilterOptions,
  credential: credentialFilterOptions.value,
  group: groupFilterOptions.value
}))

// Every picked value of a list filter, with its name (and status color)
const pickedValues = (key) => {
  const names = new Map(
    (filterOptions.value[key] || []).filter((o) => o.value !== undefined).map((o) => [o.value, o.title])
  )
  return (filters.value[key] || []).map((v) => ({
    value: v,
    title: names.get(v) ?? v,
    color: key === 'status' ? getStatusColor(v) : undefined
  }))
}

// Every location set on network gear (the backend matches "contains", so a
// typed value works too). Reloaded after each table load: cheap, and a
// device edited elsewhere shows up.
const knownLocations = ref([])
const loadLocations = async () => {
  try {
    knownLocations.value = await deviceService.getLocations('network')
  } catch {
    // Suggestions only: a typed location still filters
  }
}
const locationOptions = computed(() => knownLocations.value)

// Computed properties
// Filters only: the search box is separate (it has its own clear)
const hasFilters = computed(() => FILTER_KEYS.some((k) => filters.value[k]))

// Methods
const loadItems = async () => {
  const { page, itemsPerPage, sortBy, search } = view.value
  await devicesStore.fetchDevicesWithPagination({
    page,
    itemsPerPage,
    sortBy,
    search,
    filters: filters.value
  })
  // A remembered page past the end (devices removed since, or a stale link):
  // go to the last page that has rows. Vuetify clamps only when the total
  // changes while the table is up, not on the first load.
  loadLocations()
  const total = devicesStore.pagination.total
  if (!devicesStore.error && page > 1 && itemsPerPage > 0 && !devicesStore.devices.length && total > 0) {
    updateView({ page: Math.ceil(total / itemsPerPage) })
  }
}

// One load per distinct view (as its URL would say it), including the first
watch(() => JSON.stringify(viewToQuery(view.value)), () => loadItems(), { immediate: true })

// Search: typed into a local field, committed (page 1) after a pause. A view
// applied from elsewhere (a saved filter, Clear) updates the field.
const searchInput = ref(view.value.search)
watch(() => view.value.search, (search) => {
  if ((searchInput.value || '').trim() !== search) searchInput.value = search
})
const onSearchInput = debounce(() => {
  updateView({ search: searchInput.value || '', page: 1 })
}, 500)
const commitSearch = () => {
  onSearchInput.cancel()
  updateView({ search: searchInput.value || '', page: 1 })
}

// A list filter takes an array (empty = off), location a string
const setFilter = (key, value) => {
  const empty = Array.isArray(value) ? !value.length : !value
  // Location is typed into: it stays while focused, even emptied. A list
  // filter's menu stays open while values are picked, so it stays too.
  if (key !== 'location' && !filterMenus[key]) dropPending(key)
  updateView({ filters: { ...filters.value, [key]: empty ? null : value }, page: 1 })
}

// The toolbar's Clear: filters only; the search, sort and page size stay.
const clearFilters = () => {
  pendingFilters.value = []
  updateView({ filters: emptyFilters(), page: 1 })
}

// The empty table's reset: filters and search
const clearAll = () => {
  onSearchInput.cancel()
  searchInput.value = ''
  pendingFilters.value = []
  updateView({ filters: emptyFilters(), search: '', page: 1 })
}

// The filter bar shows only the filters in use, plus any just added from
// "Add filter" and not yet given a value (in the order of FILTER_DEFS).
// Clearing a field's value removes it from the bar.
const FILTER_DEFS = [
  { key: 'status', label: 'Status', icon: 'mdi-circle-slice-8' },
  { key: 'type', label: 'Device Type', icon: 'mdi-shape-outline' },
  { key: 'vendor', label: 'Vendor', icon: 'mdi-domain' },
  { key: 'platform', label: 'Platform', icon: 'mdi-chip' },
  { key: 'cloud', label: 'Cloud', icon: 'mdi-cloud-outline' },
  { key: 'connection', label: 'Connection', icon: 'mdi-lan-connect' },
  { key: 'monitoring', label: 'Monitoring', icon: 'mdi-pulse' },
  { key: 'location', label: 'Location', icon: 'mdi-map-marker-outline' },
  { key: 'credential', label: 'Credential', icon: 'mdi-key-outline' },
  { key: 'group', label: 'Group', icon: 'mdi-folder-outline' }
]
const pendingFilters = ref([])
const filterMenus = reactive(Object.fromEntries(FILTER_KEYS.map((k) => [k, false])))
const shownFilterKeys = computed(() =>
  FILTER_DEFS.map((f) => f.key).filter((k) => filters.value[k] || pendingFilters.value.includes(k))
)
const shownFilterDefs = computed(() => FILTER_DEFS.filter((f) => shownFilterKeys.value.includes(f.key)))
const addableFilters = computed(() => FILTER_DEFS.filter((f) => !shownFilterKeys.value.includes(f.key)))
const filterFieldProps = {
  variant: 'outlined',
  density: 'compact',
  hideDetails: true,
  clearable: true,
  class: 'filter-field'
}

const dropPending = (key) => {
  if (pendingFilters.value.includes(key)) pendingFilters.value = pendingFilters.value.filter((k) => k !== key)
}

// Adds the field, focuses it and opens its list, so picking a filter is two clicks
const locationField = ref(null)
const setLocationField = (el) => { locationField.value = el }
const addFilter = async (key) => {
  if (!pendingFilters.value.includes(key)) pendingFilters.value = [...pendingFilters.value, key]
  await nextTick()
  if (key === 'location') locationField.value?.focus()
  filterMenus[key] = true
}

// A field added and closed without a value goes away again. Location is typed
// into (its list may be empty), so it goes when it loses focus instead.
watch(() => ({ ...filterMenus }), (menus) => {
  for (const k of pendingFilters.value) {
    if (k !== 'location' && !menus[k] && !filters.value[k]) dropPending(k)
  }
})
const onLocationFocus = (focused) => {
  if (focused && !pendingFilters.value.includes('location')) pendingFilters.value = [...pendingFilters.value, 'location']
  if (!focused) dropPending('location')
}

// Saved filters: apply one (its filters, search and sort; the page size stays).
// A criterion naming a group or credential that is gone is dropped and said.
const savedFiltersStore = useSavedFiltersStore()
const currentSaved = computed(() => savedFiltersStore.matching(view.value))

const applySaved = (saved) => {
  const next = normalizeView({ ...saved, page: 1, itemsPerPage: view.value.itemsPerPage })
  const dropped = []
  // Ids a saved filter names that are gone: dropped one by one (the
  // sentinels stay); the filter goes if nothing is left
  const dropGone = (key, exists, what) => {
    const values = next.filters[key]
    if (!values) return
    const kept = values.filter((v) => v === NO_VALUE || v === ANY_VALUE || exists(v))
    if (kept.length === values.length) return
    next.filters[key] = kept.length ? kept : null
    dropped.push(`${values.length - kept.length > 1 ? `${values.length - kept.length} ${what}s were` : `a ${what} was`} deleted`)
  }
  if (groupsStore.loaded) dropGone('group', (id) => groupsStore.byId.has(id), 'group')
  const credentials = settingsStore.apiCredentials || []
  if (canEdit.value && credentials.length) dropGone('credential', (id) => credentials.some((c) => c.id === id), 'credential')
  if (integrationsLoaded.value) {
    dropGone('cloud', (id) => settingsStore.cloudIntegrations.some((i) => i.id === id), 'cloud integration')
  }
  if (dropped.length) {
    notifications.showWarning(`Part of the saved filter no longer applies (${dropped.join(', ')}); showing the rest.`)
  }
  onSearchInput.cancel()
  updateView(next)
}

// A saved view in words, for the saved-filters menu. An id that is gone is
// named as such ('deleted'), or '…' while its list hasn't loaded.
const describeView = (saved) => {
  const v = normalizeView(saved)
  const parts = []
  const titles = (key, { prefix, loaded = true } = {}) => {
    const values = v.filters[key]
    if (!values) return
    const names = values.map((value) => {
      const match = filterOptions.value[key].find((o) => o.value === value)
      return match ? match.title : (loaded ? 'deleted' : '…')
    })
    parts.push(prefix ? `${prefix}: ${names.join(' or ')}` : names.join(' or '))
  }
  titles('status')
  titles('type')
  titles('vendor')
  titles('platform', { prefix: 'Platform' })
  titles('cloud', { prefix: 'Cloud', loaded: integrationsLoaded.value })
  titles('connection', { prefix: 'Connection' })
  titles('monitoring')
  if (v.filters.location) parts.push(`Location: ${v.filters.location}`)
  titles('group', { prefix: 'Group', loaded: groupsStore.loaded })
  titles('credential', { prefix: 'Credential', loaded: canEdit.value && (settingsStore.apiCredentials || []).length > 0 })
  if (v.search) parts.push(`“${v.search}”`)
  if (v.sortBy.length) {
    const header = headers.find((h) => h.key === v.sortBy[0].key)
    parts.push(`by ${header?.title || v.sortBy[0].key} ${v.sortBy[0].order === 'desc' ? '↓' : '↑'}`)
  }
  return parts.join(' · ') || 'All devices'
}

const refreshTable = () => {
  loadItems()
}

const syncDevices = async () => {
  try {
    await devicesStore.syncDevices()
    await refreshTable()
  } catch (error) {
    // Error is already stored in devicesStore.error and will be displayed
    console.error('Sync failed:', error)
  }
}

// Device actions
const handleRowClick = (event, { item }) => {
  if (!event.target.closest('.v-btn') && !event.target.closest('.v-checkbox')) {
    router.push(`/devices/${item.id}`)
  }
}

const viewDevice = (device) => {
  router.push(`/devices/${device.id}`)
}

const editDevice = (device) => {
  emit('edit-device', device)
}

const authStore = useAuthStore()
const notifications = useNotificationsStore()
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

// Remove (admin only, like DELETE /devices/:id)
const removeDialog = ref(false)
const removeTarget = ref(null)
const removing = ref(false)

const confirmRemove = (device) => {
  removeTarget.value = device
  removeDialog.value = true
}

const doRemove = async () => {
  const device = removeTarget.value
  removing.value = true
  try {
    await devicesStore.deleteDevice(device.id)
    selectedItems.value = selectedItems.value.filter((id) => id !== device.id)
    notifications.showSuccess(`Removed ${device.name}`)
    removeDialog.value = false
    refreshTable()
  } catch (err) {
    notifications.showError(err.userMessage || err.message || 'Could not remove the device')
  } finally {
    removing.value = false
  }
}

// Bulk actions
const bulkLiveBusy = ref(false)

// Each device is checked server-side (platform, IP, credential); report the
// ones that couldn't be changed by name and reason instead of failing silently.
const bulkLiveMonitoring = async (enabled) => {
  bulkLiveBusy.value = true
  const failures = []
  let changed = 0
  for (const id of selectedItems.value) {
    const device = devicesStore.devices.find((d) => d.id === id)
    try {
      await deviceService.setLiveMonitoring(id, enabled)
      devicesStore.updateDeviceLocally(id, { liveMonitoring: enabled })
      changed += 1
    } catch (err) {
      failures.push(`${device?.name || id}: ${err.userMessage || err.message}`)
    }
  }
  bulkLiveBusy.value = false
  const verb = enabled ? 'on' : 'off'
  if (changed) notifications.showSuccess(`Live monitoring turned ${verb} for ${changed} device(s)`)
  if (failures.length) {
    notifications.showWarning(failures.join('\n'), `${failures.length} device(s) not changed`)
  }
}

// Ping on/off for the selection (one request; watched devices are always pinged).
// Turning it off clears each device's ping result, so its status is its cloud's.
const bulkPingBusy = ref(false)
const bulkPing = async (enabled) => {
  bulkPingBusy.value = true
  try {
    const ids = [...selectedItems.value]
    const { updated } = await deviceService.setPingEnabled(ids, enabled)
    for (const id of ids) {
      devicesStore.updateDeviceLocally(id, {
        pingEnabled: enabled,
        ...(!enabled && { pingStatus: null, pingResponseTime: null, consecutiveFailures: 0 }),
      })
    }
    notifications.showSuccess(updated
      ? `Ping ${enabled ? 'turned on' : 'turned off'} for ${updated} device(s)`
      : `Ping was already ${enabled ? 'on' : 'off'} for these devices`)
  } catch (err) {
    notifications.showError(err.userMessage || err.message, 'Ping not changed')
  } finally {
    bulkPingBusy.value = false
  }
}

// Config backup of the selection: one queued run (POST /backups/run). The
// results reach the status bar through the backup:* socket events, as from the
// Config Backups page: one device's result, or for several the run summary
// plus each failure; devices with no per-device config (cloud APs) are counted
// as skipped there, not failed. "Queued" is a flash; the result is kept.
const backupsStore = useBackupsStore()
const bulkBackupBusy = ref(false)

const bulkBackup = async () => {
  const count = selectedItems.value.length
  bulkBackupBusy.value = true
  try {
    await backupsStore.runBackup([...selectedItems.value])
    notifications.showInfo(`Backup queued for ${count} device(s)`, 'Config Backup')
  } catch (err) {
    notifications.showError(err.userMessage || err.message || 'Failed to queue the backup', 'Config Backup')
  } finally {
    bulkBackupBusy.value = false
  }
}

// Merge: the selection can span table pages, so fetch rows not on this one.
const credentialDialog = ref(false)
const groupDialog = ref(false)
const mergeDialog = ref(false)
const mergeCandidates = ref([])
const mergeLoading = ref(false)

const openMerge = async () => {
  mergeLoading.value = true
  try {
    mergeCandidates.value = await Promise.all(selectedItems.value.map(async (id) =>
      devicesStore.devices.find((d) => d.id === id) || (await deviceService.getDevice(id)).data
    ))
    mergeDialog.value = true
  } catch (err) {
    notifications.showError(err.userMessage || err.message || 'Could not load the selected devices')
  } finally {
    mergeLoading.value = false
  }
}

const onMerged = () => {
  mergeDialog.value = false
  selectedItems.value = []
  refreshTable()
}

// A cloud sync job finished (device:sync:completed): show what it changed.
watch(() => devicesStore.lastSyncResult, () => refreshTable())

// CSV export: every matching device (not just this page), or the selection
const exporting = ref(false)
const API_STATUS_LABELS = { connected: 'Connected', failed: 'Failed', untested: 'Untested', 'no-credentials': 'No credential' }
const CSV_HEADERS = [
  'Name', 'Type', 'Vendor', 'Platform', 'Model', 'Serial', 'MAC Address', 'IP Address', 'Location',
  'Status', 'Ping Status', 'Cloud Status', 'Managed', 'Cloud Integration', 'Firmware', 'Credential',
  'API Status', 'API Last Tested', 'Last Seen'
]
const csvRow = (d) => [
  d.name, deviceTypeInfo(d.type).label, VendorInfo[d.vendor]?.label || d.vendor,
  PlatformInfo[d.platform]?.label || d.platform, d.model, d.serial, d.macAddress, d.ipAddress, d.location,
  d.status, d.pingStatus, d.managementMode === 'cloud' ? d.cloudStatus : '', getManagementChip(d).label,
  d.cloudIntegration?.name, d.firmwareVersion, d.apiCredential?.name,
  API_STATUS_LABELS[getApiConnectionStatus(d)], d.apiLastTested, d.lastSeen
]

const exportRows = async (rows, label) => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  downloadCsv(`devices-${label}-${stamp}.csv`, toCsv(CSV_HEADERS, rows.map(csvRow)))
  notifications.showSuccess(`Exported ${rows.length} device(s)`)
}

const exportToCsv = async () => {
  exporting.value = true
  try {
    // itemsPerPage -1 = no limit: every row matching the search and filters.
    // Network gear only, like the table (watched devices have their own list).
    const { data } = await deviceService.getDevicesWithPagination({
      itemsPerPage: -1,
      sortBy: view.value.sortBy,
      search: view.value.search,
      filters: { ...filters.value, class: 'network' }
    })
    await exportRows(data, 'all')
  } catch (err) {
    notifications.showError(err.userMessage || err.message || 'Export failed')
  } finally {
    exporting.value = false
  }
}

// The selection can span table pages, so fetch rows not on this one (as Merge does)
const exportSelected = async () => {
  exporting.value = true
  try {
    const rows = await Promise.all(selectedItems.value.map(async (id) =>
      devicesStore.devices.find((d) => d.id === id) || (await deviceService.getDevice(id)).data
    ))
    await exportRows(rows, 'selected')
  } catch (err) {
    notifications.showError(err.userMessage || err.message || 'Export failed')
  } finally {
    exporting.value = false
  }
}

// Utility functions
const getStatusColor = (status) => {
  const colors = {
    online: 'success',
    offline: 'error',
    warning: 'warning',
    maintenance: 'info',
    acknowledged: 'grey'
  }
  return colors[status] || 'grey'
}

const getStatusIcon = (status) => {
  const icons = {
    online: 'mdi-check-circle',
    offline: 'mdi-close-circle',
    warning: 'mdi-alert-circle',
    maintenance: 'mdi-wrench',
    acknowledged: 'mdi-check-circle-outline'
  }
  return icons[status] || 'mdi-help-circle'
}

// Name of the cloud plane managing a device ("Central", "Mist", ...), for
// labels and tooltips. Falls back to the generic "Cloud" when unknown.
const cloudPlaneName = (item) =>
  cloudProviderLabel(item.cloudIntegration?.provider)

// Three-state "Managed" chip: prefers the device-reported cloudManaged truth
// over the record-keeping managementMode field, falling back to the latter
// (outlined, with a "?") when the device has never been probed. Short labels
// so the column stays narrow; the tooltip says it in full.
const getManagementChip = (item) => {
  const plane = cloudPlaneName(item)
  if (item.cloudManaged === true) {
    return { label: plane, title: `${plane}-managed`, color: 'info', variant: 'tonal', icon: 'mdi-cloud' }
  }
  if (item.cloudManaged === false) {
    return { label: 'Local', title: 'Locally managed', color: 'success', variant: 'tonal', icon: 'mdi-lan-connect' }
  }
  // cloudManaged is null/undefined - fall back to managementMode, unverified
  if (item.managementMode === 'cloud') {
    return { label: plane, title: `${plane} (unverified: not yet probed)`, unverified: true, color: 'grey', variant: 'outlined', icon: 'mdi-cloud-outline' }
  }
  return { label: 'Direct', title: 'Direct (unverified: not yet probed)', unverified: true, color: 'grey', variant: 'outlined', icon: 'mdi-lan-connect' }
}

// Returns a warning string when the device's own view of cloud ownership
// disagrees with how the device record was added to inventory, or null.
const getManagementMismatch = (item) => {
  const plane = cloudPlaneName(item)
  if (item.cloudManaged === true && item.managementMode === 'direct') {
    return `Device reports it is ${plane}-managed but was added as directly managed - direct config changes will be rejected by the device.`
  }
  if (item.cloudManaged === false && item.managementMode === 'cloud') {
    return `Device reports it is locally managed but was added as ${plane}-managed - configuration may not be pushed via ${plane} as expected.`
  }
  return null
}

const formatLastSeen = (lastSeen) => {
  if (!lastSeen) return 'Unknown'
  
  try {
    return timeAgo(lastSeen)
  } catch (error) {
    return 'Unknown'
  }
}

// The device's own last connection test (Device.api*), not the shared
// credential's status, which every device using it would echo.
const getApiConnectionStatus = (device) => {
  if (!device.apiCredentialId) return 'no-credentials'
  if (!device.apiLastTested) return 'untested'
  return device.apiTestStatus === 'success' ? 'connected' : 'failed'
}

const getErrorTitle = (error) => {
  if (!error) return 'Error'

  const titles = {
    NETWORK: 'Network Connection Error',
    CONNECTION: 'Connection Failed',
    TIMEOUT: 'Request Timeout',
    UNAUTHORIZED: 'Authentication Required',
    FORBIDDEN: 'Access Denied',
    NOT_FOUND: 'Not Found',
    SERVER_ERROR: 'Server Error',
    BAD_REQUEST: 'Invalid Request',
    VALIDATION_ERROR: 'Validation Error',
    RATE_LIMIT: 'Rate Limit Exceeded'
  }

  return titles[error.type] || 'Error Loading Devices'
}

const retryLoad = () => {
  devicesStore.clearError()
  refreshTable()
}

// A rate-limited load retries once the API takes requests again (its
// Retry-After, capped so a long window still gets a try every 2 minutes).
const rateLimitRetryAt = ref(null)
let rateLimitTimer = null
watch(() => devicesStore.error, (error) => {
  clearTimeout(rateLimitTimer)
  rateLimitRetryAt.value = null
  if (error?.type !== 'RATE_LIMIT') return
  const waitMs = Math.min((error.retryAfter || 30) * 1000 + 500, 120000)
  rateLimitRetryAt.value = Date.now() + waitMs
  rateLimitTimer = setTimeout(() => {
    rateLimitRetryAt.value = null
    if (devicesStore.error?.type === 'RATE_LIMIT') retryLoad()
  }, waitMs)
})
onUnmounted(() => clearTimeout(rateLimitTimer))

// Initialize table
onMounted(() => {
  if (canEdit.value && !settingsStore.apiCredentials?.length) {
    settingsStore.fetchApiCredentials().catch(() => {})
  }
  groupsStore.ensureGroups().catch(() => {})
  // The Cloud filter's integration names (every role may list them)
  settingsStore.fetchCloudIntegrations()
    .then(() => { integrationsLoaded.value = true })
    .catch(() => {})
  // The first load runs from the view watcher above
})

// DevicesView refreshes the table after merging from its duplicate prompt.
defineExpose({ refreshTable })
</script>

<style scoped>
.device-table {
  height: 100%;
}

.device-data-table :deep(.v-table__wrapper) {
  height: calc(100dvh - 352px);
  min-height: 400px;
}

/* One row at every width (see compactToolbar) */
.table-title {
  flex-wrap: nowrap !important;
}

.table-heading {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
}

.table-heading > * {
  flex-shrink: 0;
}

/* A long saved-filter name gives way first; hover shows it all */
.table-heading > .saved-chip {
  flex-shrink: 1;
  min-width: 0;
}

.saved-chip :deep(.v-chip__content) {
  min-width: 0;
}

.table-toolbar {
  flex: 0 0 auto;
}

.table-toolbar .table-search {
  flex: none;
  width: 250px;
}

.table-toolbar.tight {
  flex: 1 1 auto;
  min-width: 0;
}

.table-toolbar.tight .table-search {
  flex: 1 1 0;
  width: auto;
  min-width: 0;
}

/* Fields share the row: a few grow (up to the cap) so long values show,
   many shrink toward the basis and then wrap to another row. */
.filter-field {
  flex: 1 1 200px;
  min-width: 160px;
  max-width: 360px;
}

/* A list filter's value stays on one line: only the first selection box
   has content, and the row never wraps. */
.filter-field :deep(.v-field__input) {
  flex-wrap: nowrap;
  overflow: hidden;
}

.filter-field :deep(.v-select__selection ~ .v-select__selection) {
  display: none;
}

/* ...and that box takes the field's whole width, so the summary can fit
   as many values as there is room for. (Not :first-child: Vuetify puts a
   hidden <select> first; the other boxes are hidden anyway.) */
.filter-field :deep(.v-select__selection) {
  flex: 1 1 0;
  min-width: 0;
}

/* Phones: rows stack, so the table grows with the page instead of scrolling
   inside a box. */
@media (max-width: 599.98px) {
  .device-data-table :deep(.v-table__wrapper) {
    height: auto;
    min-height: 0;
  }

  .filter-bar {
    padding-left: 8px !important;
    padding-right: 8px !important;
  }

  .filter-field {
    flex: 1 1 140px;
    min-width: 140px;
  }
}

/* v-card's overflow: hidden would make the card the sticky container; clip keeps the rounded corners without that. */
.device-table-card {
  overflow: clip;
}

.bulk-actions-bar {
  position: sticky;
  top: var(--v-layout-top);
  z-index: 2;
  /* Opaque so rows don't show through while it's pinned. */
  background:
    linear-gradient(rgba(var(--v-theme-primary), 0.1), rgba(var(--v-theme-primary), 0.1)),
    rgb(var(--v-theme-surface));
  border-bottom: 1px solid rgba(var(--v-theme-primary), 0.2);
}

.device-data-table :deep(.v-data-table__tr:hover) {
  background-color: rgba(var(--v-theme-primary), 0.04);
  cursor: pointer;
}

.device-data-table :deep(.v-data-table__tr:hover .v-btn) {
  opacity: 1;
}

.device-data-table :deep(.v-btn) {
  opacity: 0.6;
  transition: opacity 0.2s ease;
}
</style>