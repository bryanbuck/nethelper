<template>
  <!-- The Devices page's Watched list: non-network devices (printers, IoT,
       servers...) NetHelper only pings. Its own, simpler table; the data comes
       straight from the service so the store's network-gear page is untouched. -->
  <div>
    <v-card elevation="2">
      <v-card-title ref="toolbar" class="watched-title d-flex align-center justify-space-between ga-2">
        <div v-if="!tightToolbar" class="d-flex align-center text-no-wrap">
          <v-icon class="mr-2" color="primary">mdi-eye-outline</v-icon>
          Watched Devices
          <v-chip v-if="total > 0" class="ml-2" size="small" variant="outlined">{{ total }} devices</v-chip>
        </div>
        <div class="watched-toolbar d-flex align-center ga-2" :class="{ tight: tightToolbar }">
          <v-text-field
            v-model="searchInput"
            density="compact"
            variant="outlined"
            hide-details
            clearable
            :placeholder="tightToolbar ? 'Search...' : 'Search watched devices...'"
            aria-label="Search watched devices"
            prepend-inner-icon="mdi-magnify"
            class="watched-search"
            @update:model-value="onSearch"
          />
          <v-select
            v-model="category"
            :items="categories"
            density="compact"
            variant="outlined"
            hide-details
            clearable
            label="Category"
            class="watched-category"
          />
          <ActionButton variant="outlined" icon="mdi-refresh" label="Refresh" :compact="tightToolbar" :loading="loading" @click="load" />
        </div>
      </v-card-title>

      <v-slide-y-transition>
        <v-card-actions v-if="selected.length" class="px-4">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 w-100">
            <span class="font-weight-medium">{{ selected.length }} selected</span>
            <div v-if="canEdit" class="d-flex flex-wrap align-center ga-2">
              <OfflineAckMenu :device-ids="selected" @done="load" />
              <v-btn variant="outlined" size="small" prepend-icon="mdi-bell-outline" :loading="alertsBusy" @click="setAlerts(selected, true)">
                Alerts on
              </v-btn>
              <v-btn variant="outlined" size="small" prepend-icon="mdi-bell-off-outline" :loading="alertsBusy" @click="setAlerts(selected, false)">
                Alerts off
              </v-btn>
              <v-menu>
                <template #activator="{ props: menuProps }">
                  <v-btn v-bind="menuProps" variant="outlined" size="small" prepend-icon="mdi-timer-outline" append-icon="mdi-menu-down" :loading="alertsBusy">
                    Alert delay
                  </v-btn>
                </template>
                <v-list density="compact">
                  <v-list-item
                    v-for="option in ALERT_DELAY_OPTIONS"
                    :key="option.value"
                    :title="option.title"
                    :subtitle="option.subtitle"
                    @click="setDelay(selected, option.value)"
                  />
                </v-list>
              </v-menu>
              <v-menu>
                <template #activator="{ props: menuProps }">
                  <v-btn v-bind="menuProps" variant="outlined" size="small" prepend-icon="mdi-shape-outline" append-icon="mdi-menu-down" :loading="categoryBusy">
                    Category
                  </v-btn>
                </template>
                <v-list density="compact">
                  <v-list-item
                    v-for="option in categories"
                    :key="option.value"
                    :title="option.title"
                    :prepend-icon="option.icon"
                    @click="setCategory(selected, option.value)"
                  />
                </v-list>
              </v-menu>
              <v-btn variant="outlined" size="small" prepend-icon="mdi-folder-plus-outline" @click="groupDialog = true">Group</v-btn>
            </div>
          </div>
        </v-card-actions>
      </v-slide-y-transition>

      <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mx-4 mb-2">{{ error }}</v-alert>

      <v-data-table-server
        v-model="selected"
        v-model:page="page"
        v-model:items-per-page="itemsPerPage"
        v-model:sort-by="sortBy"
        :headers="shownHeaders"
        :items="rows"
        :items-length="total"
        :loading="loading"
        item-value="id"
        :show-select="canEdit"
        @update:options="load"
      >
        <template #[`item.name`]="{ item }">
          <router-link :to="`/devices/${item.id}`" class="text-primary font-weight-medium text-decoration-none">
            {{ item.name }}
          </router-link>
          <div v-if="item.model" class="text-caption text-medium-emphasis">{{ item.model }}</div>
        </template>
        <template #[`item.category`]="{ item }">
          <span class="d-inline-flex align-center ga-1">
            <v-icon size="18" :icon="categoryInfo(item.category).icon" />
            {{ categoryInfo(item.category).label }}
          </span>
        </template>
        <template #[`item.status`]="{ item }">
          <v-chip size="small" variant="tonal" :color="statusInfo(displayStatus(item)).color" :prepend-icon="statusInfo(displayStatus(item)).icon">
            {{ statusInfo(displayStatus(item)).label }}
          </v-chip>
        </template>
        <template #[`item.ipAddress`]="{ item }">
          {{ item.ipAddress || '—' }}
          <div v-if="item.metadata?.macVendor" class="text-caption text-medium-emphasis">{{ item.metadata.macVendor }}</div>
        </template>
        <template #[`item.connectedTo`]="{ item }">
          <router-link
            v-if="item.connectedTo"
            :to="{ path: `/devices/${item.connectedTo.deviceId}`, query: { tab: 'ports', port: item.connectedTo.portLabel || item.connectedTo.port } }"
            class="text-primary text-decoration-none"
            :class="{ 'text-medium-emphasis': item.connectedTo.state === 'gone' }"
            :title="item.connectedTo.state === 'gone' ? 'Last seen here; not on this port now' : 'Seen on this switch port'"
          >
            {{ connectedText(item.connectedTo) }}
          </router-link>
          <span v-else class="text-medium-emphasis">—</span>
        </template>
        <template #[`item.uptime`]="{ item }">
          <span :class="`text-${uptime(item).color}`" :title="uptime(item).detail">{{ uptime(item).text }}</span>
        </template>
        <template #[`item.lastSeen`]="{ item }">
          {{ item.pingLastSeen || item.lastSeen ? timeAgo(item.pingLastSeen || item.lastSeen) : 'Never' }}
        </template>
        <template #[`item.alertWhenOffline`]="{ item }">
          <v-btn
            :icon="item.alertWhenOffline ? 'mdi-bell' : 'mdi-bell-off-outline'"
            :color="item.alertWhenOffline ? 'primary' : undefined"
            variant="text"
            size="small"
            :disabled="!canEdit"
            :title="item.alertWhenOffline ? 'Alerts when offline (click to turn off)' : 'No alert when offline (click to turn on)'"
            :aria-label="item.alertWhenOffline ? 'Turn offline alerts off' : 'Turn offline alerts on'"
            @click="setAlerts([item.id], !item.alertWhenOffline)"
          />
          <span
            v-if="item.alertWhenOffline && alertDelayInfo(item.alertDelaySeconds).short"
            class="text-caption text-medium-emphasis"
            :title="alertDelayInfo(item.alertDelaySeconds).title"
          >{{ alertDelayInfo(item.alertDelaySeconds).short }}</span>
        </template>
        <template #[`item.actions`]="{ item }">
          <v-btn v-if="canEdit" icon="mdi-pencil" variant="text" size="small" aria-label="Edit" title="Edit" @click="edit(item)" />
          <v-btn v-if="isAdmin" icon="mdi-delete" variant="text" size="small" color="error" aria-label="Stop watching" title="Stop watching" @click="toDelete = item" />
        </template>
        <template #no-data>
          <div class="pa-6 text-center text-medium-emphasis">
            <template v-if="status || category || search">No watched devices match.</template>
            <template v-else>
              Nothing is watched yet. Watch a printer, a camera or any other device from a Discovery scan,
              from a switch's Ports tab, or with Watch a Device above.
            </template>
          </div>
        </template>
      </v-data-table-server>
    </v-card>

    <WatchDeviceDialog v-model="editOpen" :device="editing" @saved="load" />
    <DeviceGroupMembershipDialog v-model="groupDialog" :device-ids="selected" @changed="load" />

    <v-dialog :model-value="Boolean(toDelete)" max-width="440" @update:model-value="toDelete = null">
      <v-card v-if="toDelete">
        <v-card-title>Stop watching {{ toDelete.name }}?</v-card-title>
        <v-card-text>The device and its history are removed from NetHelper.</v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="toDelete = null">Cancel</v-btn>
          <v-btn color="error" variant="flat" :loading="deleting" @click="remove">Stop watching</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { debounce } from 'lodash-es'
import deviceService from '@/services/device.service'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import { useElementWidth } from '@/composables/useElementWidth'
import { usePhoneColumns } from '@/composables/usePhoneColumns'
import { DeviceStatusInfo, displayStatus } from '@/models/Device'
import { timeAgo } from '@/models/activity'
import { categoryInfo, categoryOptions, uptimeInfo, connectedText, ALERT_DELAY_OPTIONS, alertDelayInfo, pickerToDelay } from '@/models/watched-devices'
import {
  WATCHED_VIEW_QUERY_KEYS, defaultWatchedView, normalizeWatchedView, watchedViewToQuery, watchedViewFromQuery,
  hasWatchedViewQuery, sameWatchedView, readLastWatchedView, writeLastWatchedView
} from '@/models/watched-view'
import ActionButton from '@/components/common/ActionButton.vue'
import OfflineAckMenu from './OfflineAckMenu.vue'
import WatchDeviceDialog from './WatchDeviceDialog.vue'
import DeviceGroupMembershipDialog from './DeviceGroupMembershipDialog.vue'

const authStore = useAuthStore()
const notifications = useNotificationsStore()
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))
const isAdmin = computed(() => authStore.userRole === 'admin')

const rows = ref([])
const total = ref(0)
const summary = ref({ total: 0, online: 0, offline: 0, warning: 0, unknown: 0 })
const loading = ref(false)
const error = ref('')
const selected = ref([])

// The view (status, category, search, sort, page, page size) lives in the
// URL while this list shows and is remembered per user (models/watched-view.js):
// a bare /devices?class=watched reopens the last one.
const route = useRoute()
const router = useRouter()
const userId = authStore.user?.id || null
const startView = hasWatchedViewQuery(route.query)
  ? watchedViewFromQuery(route.query)
  : (readLastWatchedView(userId) || defaultWatchedView())

const page = ref(startView.page)
const itemsPerPage = ref(startView.itemsPerPage)
const sortBy = ref(startView.sortBy)
const search = ref(startView.search)
const searchInput = ref(startView.search)
const status = ref(startView.status)
const category = ref(startView.category)
const categories = categoryOptions()

const currentView = () => normalizeWatchedView({
  status: status.value,
  category: category.value,
  search: search.value,
  sortBy: sortBy.value,
  page: page.value,
  itemsPerPage: itemsPerPage.value
})
const syncUrl = () => {
  const view = currentView()
  writeLastWatchedView(userId, view)
  if (route.path !== '/devices' || route.query.class !== 'watched') return
  const rest = Object.fromEntries(Object.entries(route.query).filter(([k]) => !WATCHED_VIEW_QUERY_KEYS.includes(k)))
  const query = { ...rest, ...watchedViewToQuery(view) }
  if (JSON.stringify(query) !== JSON.stringify(route.query)) router.replace({ query })
}
watch([status, category, search, sortBy, page, itemsPerPage], syncUrl, { deep: true, immediate: true })

// Follow the URL when it changes under us (back/forward, a pasted link)
let applying = false
watch(() => route.query, (query) => {
  if (route.path !== '/devices' || query.class !== 'watched' || !hasWatchedViewQuery(query)) return
  const next = watchedViewFromQuery(query)
  if (sameWatchedView(next, currentView())) return
  // Only a status/category change triggers the watcher that resets the page
  applying = next.status !== status.value || next.category !== category.value
  status.value = next.status
  category.value = next.category
  search.value = next.search
  searchInput.value = next.search
  sortBy.value = next.sortBy
  itemsPerPage.value = next.itemsPerPage
  page.value = next.page
  load()
})

const statCards = [
  { key: 'online', status: 'online', label: 'Online', color: 'success', icon: 'mdi-check-circle' },
  { key: 'offline', status: 'offline', label: 'Offline', color: 'error', icon: 'mdi-close-circle' },
  { key: 'warning', status: 'warning', label: 'Warning', color: 'warning', icon: 'mdi-alert-circle' },
  { key: 'unknown', status: 'unknown', label: 'Unknown', color: 'grey', icon: 'mdi-help-circle' },
  { key: 'total', status: null, label: 'Watched', color: 'primary', icon: 'mdi-eye-outline' }
]

// Unknown (never observed) shows only while there is something in it
const shownCards = computed(() => statCards.filter((card) =>
  card.key !== 'unknown' || summary.value.unknown > 0 || status.value === 'unknown')
  .map((card) => ({ ...card, count: summary.value[card.key], active: Boolean(card.status) && status.value === card.status })))

const headers = [
  { title: 'Name', key: 'name', sortable: true },
  { title: 'Category', key: 'category', sortable: false, cellProps: { class: 'text-no-wrap' } },
  { title: 'Status', key: 'status', sortable: true, cellProps: { class: 'text-no-wrap' } },
  { title: 'IP Address', key: 'ipAddress', sortable: true, cellProps: { class: 'text-no-wrap' } },
  { title: 'Connected To', key: 'connectedTo', sortable: false },
  { title: 'Uptime (7 d)', key: 'uptime', sortable: false, cellProps: { class: 'text-no-wrap' } },
  { title: 'Last Seen', key: 'lastSeen', sortable: true, cellProps: { class: 'text-no-wrap' } },
  { title: 'Alerts', key: 'alertWhenOffline', sortable: false, cellProps: { class: 'text-no-wrap' } },
  { title: 'Actions', key: 'actions', sortable: false, cellProps: { class: 'text-no-wrap' } }
]
const shownHeaders = usePhoneColumns(computed(() => headers), ['name', 'status', 'uptime', 'actions'])

const statusInfo = (value) => DeviceStatusInfo[value] || { label: value || 'Unknown', color: 'grey', icon: 'mdi-help-circle' }
const uptime = (item) => uptimeInfo(item.availability?.['7d'])

let seq = 0
async function load() {
  const mine = ++seq
  loading.value = true
  try {
    const response = await deviceService.getDevicesWithPagination({
      page: page.value,
      itemsPerPage: itemsPerPage.value,
      sortBy: sortBy.value,
      search: search.value,
      filters: {
        class: 'watched',
        ...(status.value && { status: status.value }),
        ...(category.value && { category: category.value })
      }
    })
    if (mine !== seq) return
    rows.value = response.data || []
    total.value = response.pagination?.total ?? rows.value.length
    // A remembered or linked page past the end: go to the last one
    if (!rows.value.length && total.value > 0 && page.value > 1 && itemsPerPage.value > 0) {
      page.value = Math.max(1, Math.ceil(total.value / itemsPerPage.value))
      return
    }
    if (response.summary) summary.value = response.summary
    selected.value = selected.value.filter((id) => rows.value.some((r) => r.id === id))
    error.value = ''
  } catch (e) {
    if (mine === seq) error.value = e.userMessage || 'Could not load the watched devices'
  } finally {
    if (mine === seq) loading.value = false
  }
}

const onSearch = debounce(() => {
  search.value = (searchInput.value || '').trim()
  page.value = 1
  load()
}, 400)
const selectStatus = (value) => {
  status.value = value && status.value !== value ? value : null
}
watch([status, category], () => {
  // A view applied from the URL keeps its page
  if (applying) {
    applying = false
    return
  }
  page.value = 1
  load()
})

// A watched device changed state, moved port or changed address: reload (quietly, at most every few seconds)
const { on, off } = useWebSocket()
const reloadSoon = debounce(load, 3000, { maxWait: 10000 })
const onStatus = (e) => {
  if (rows.value.some((r) => r.id === e?.deviceId)) reloadSoon()
}
on('device:status:update', onStatus)
on('ports:updated', reloadSoon)
on('alert:updated', reloadSoon)
onUnmounted(() => {
  off('device:status:update', onStatus)
  off('ports:updated', reloadSoon)
  off('alert:updated', reloadSoon)
  reloadSoon.cancel()
  onSearch.cancel()
})

const alertsBusy = ref(false)
async function setAlerts(ids, enabled) {
  alertsBusy.value = true
  try {
    const { updated } = await deviceService.setOfflineAlerts(ids, enabled)
    for (const row of rows.value) if (ids.includes(row.id)) row.alertWhenOffline = enabled
    notifications.showSuccess(`Offline alerts ${enabled ? 'on' : 'off'} for ${updated} device${updated === 1 ? '' : 's'}`)
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change offline alerts')
  } finally {
    alertsBusy.value = false
  }
}

async function setDelay(ids, value) {
  const seconds = pickerToDelay(value)
  alertsBusy.value = true
  try {
    const { updated } = await deviceService.setOfflineAlerts(ids, undefined, seconds)
    for (const row of rows.value) if (ids.includes(row.id)) row.alertDelaySeconds = seconds
    const option = alertDelayInfo(seconds)
    notifications.showSuccess(`Alert delay "${option.title}" for ${updated} device${updated === 1 ? '' : 's'}`)
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change the alert delay')
  } finally {
    alertsBusy.value = false
  }
}

const categoryBusy = ref(false)
async function setCategory(ids, value) {
  categoryBusy.value = true
  try {
    const { updated } = await deviceService.setWatchedCategory(ids, value)
    notifications.showSuccess(`Category "${categoryInfo(value).label}" for ${updated} device${updated === 1 ? '' : 's'}`)
    // The category filter may now leave rows out: reload rather than patch
    load()
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change the category')
  } finally {
    categoryBusy.value = false
  }
}

const editOpen = ref(false)
const editing = ref(null)
const edit = (item) => {
  editing.value = item
  editOpen.value = true
}
const groupDialog = ref(false)

const toDelete = ref(null)
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await deviceService.deleteDevice(toDelete.value.id)
    notifications.showSuccess(`Stopped watching ${toDelete.value.name}`)
    toDelete.value = null
    load()
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not remove the device')
  } finally {
    deleting.value = false
  }
}

// The Devices page shows the counts in its status strip, beside the class switch
defineExpose({ load, statusItems: shownCards, selectStatus })

// The toolbar stays on one row: a narrow card drops its title
const TITLE_WIDTH = 940
const toolbar = ref(null)
const toolbarWidth = useElementWidth(toolbar)
const tightToolbar = computed(() => toolbarWidth.value !== null && toolbarWidth.value < TITLE_WIDTH)
</script>

<style scoped>
.watched-title {
  flex-wrap: nowrap !important;
}
.watched-search {
  flex: none;
  width: 240px;
}
.watched-category {
  flex: none;
  width: 170px;
}
.watched-toolbar.tight {
  flex: 1 1 auto;
  min-width: 0;
}
.watched-toolbar.tight .watched-search,
.watched-toolbar.tight .watched-category {
  flex: 1 1 0;
  width: auto;
  min-width: 0;
}
</style>
