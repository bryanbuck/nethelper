<template>
  <div>
    <v-container fluid class="pa-4">
      <div class="d-flex align-center flex-wrap mb-4 ga-2">
        <div>
          <h1 class="text-h4 font-weight-bold">Checks</h1>
          <p class="text-body-2 text-medium-emphasis mb-0">
            Services that should answer: a DNS server, a portal page, a certificate, a time server.
            Each runs from the NetHelper server on its own schedule.
          </p>
        </div>
        <v-spacer />
        <ActionButton v-if="canEdit" color="primary" variant="flat" icon="mdi-plus" label="Add check" keep-label @click="add" />
      </div>

      <v-row class="mb-4">
        <v-col v-for="card in statCards" :key="card.key" cols="6" md="3">
          <v-card
            :variant="status === card.status && card.status ? 'flat' : 'tonal'"
            :color="card.color"
            link
            :aria-pressed="status === card.status && Boolean(card.status)"
            @click="selectStatus(card.status)"
          >
            <v-card-text class="d-flex align-center">
              <div class="flex-grow-1">
                <div class="text-h5 font-weight-bold">{{ card.count }}</div>
                <div class="text-body-2">{{ card.label }}</div>
              </div>
              <v-icon size="32">{{ status === card.status && card.status ? 'mdi-filter' : card.icon }}</v-icon>
            </v-card-text>
          </v-card>
        </v-col>
      </v-row>

      <v-card elevation="2">
        <v-card-title class="d-flex flex-wrap align-center justify-space-between ga-2">
          <div class="d-flex align-center">
            <v-icon class="mr-2" color="primary">mdi-heart-pulse</v-icon>
            Checks
            <v-chip v-if="shown.length" class="ml-2" size="small" variant="outlined">{{ shown.length }}</v-chip>
          </div>
          <div class="d-flex flex-wrap flex-sm-nowrap align-center ga-2">
            <v-text-field
              v-model="search"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              placeholder="Search checks..."
              prepend-inner-icon="mdi-magnify"
              class="checks-search"
            />
            <v-select
              v-model="type"
              :items="types"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              label="Type"
              class="checks-type"
            />
            <ActionButton variant="outlined" icon="mdi-refresh" label="Refresh" :loading="loading" @click="load" />
          </div>
        </v-card-title>

        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mx-4 mb-2">{{ error }}</v-alert>

        <!-- Bulk actions on the selection (POST /checks/bulk) -->
        <v-slide-y-transition>
          <v-card-actions v-if="selected.length" class="px-4">
            <div class="d-flex flex-wrap align-center justify-space-between ga-2 w-100">
              <span class="font-weight-medium">{{ selected.length }} selected</span>
              <div class="d-flex flex-wrap align-center ga-2">
                <v-btn
                  v-for="a in BULK_BUTTONS"
                  :key="a.action"
                  variant="outlined"
                  size="small"
                  :color="a.color"
                  :prepend-icon="a.icon"
                  :loading="bulkBusy === a.action"
                  :disabled="Boolean(bulkBusy) && bulkBusy !== a.action"
                  @click="a.action === 'delete' ? (bulkDelete = true) : bulk(a.action)"
                >
                  {{ a.label }}
                </v-btn>
                <v-btn variant="text" size="small" @click="selected = []">Clear</v-btn>
              </div>
            </div>
          </v-card-actions>
        </v-slide-y-transition>

        <v-data-table
          v-model="selected"
          v-model:expanded="expanded"
          :show-select="canEdit"
          :headers="shownHeaders"
          :items="shown"
          :loading="loading"
          item-value="id"
          show-expand
          :items-per-page="50"
          :sort-by="[{ key: 'statusOrder', order: 'asc' }]"
        >
          <template #[`item.statusOrder`]="{ item }">
            <v-chip size="small" variant="tonal" :color="checkStatusInfo(item.status).color" :prepend-icon="checkStatusInfo(item.status).icon">
              {{ checkStatusInfo(item.status).label }}
            </v-chip>
          </template>
          <template #[`item.name`]="{ item }">
            <span class="font-weight-medium">{{ item.name }}</span>
            <div class="text-caption text-medium-emphasis">
              <v-icon size="14" :icon="checkTypeInfo(item.type).icon" /> {{ checkTypeInfo(item.type).label }}
            </div>
          </template>
          <template #[`item.target`]="{ item }">
            <span class="text-no-wrap">{{ targetText(item) }}</span>
            <div class="text-caption text-medium-emphasis">{{ checkSummary(item) }}</div>
          </template>
          <template #[`item.device`]="{ item }">
            <router-link v-if="item.device" :to="`/devices/${item.device.id}`" class="text-primary text-decoration-none">
              {{ item.device.name }}
            </router-link>
            <span v-else class="text-medium-emphasis">Standalone</span>
            <div v-if="item.device && item.decidesStatus" class="text-caption text-medium-emphasis">Decides its status</div>
          </template>
          <template #[`item.lastResult`]="{ item }">
            <span :class="{ 'text-medium-emphasis': !item.lastResult }">{{ item.lastResult || (item.enabled ? 'Waiting for the first run' : 'Turned off') }}</span>
          </template>
          <template #[`item.lastCheckedAt`]="{ item }">
            {{ item.lastCheckedAt ? timeAgo(item.lastCheckedAt) : '—' }}
            <div v-if="item.lastLatencyMs != null" class="text-caption text-medium-emphasis">{{ item.lastLatencyMs }} ms</div>
          </template>
          <template #[`item.alertWhenFailing`]="{ item }">
            <v-icon
              :icon="item.alertWhenFailing ? 'mdi-bell' : 'mdi-bell-off-outline'"
              :color="item.alertWhenFailing ? 'primary' : undefined"
              size="18"
              :title="item.alertWhenFailing ? 'Alerts when it fails' : 'No alerts'"
            />
          </template>
          <template #[`item.actions`]="{ item }">
            <template v-if="canEdit">
              <v-btn
                icon="mdi-play"
                variant="text"
                size="small"
                :loading="running.has(item.id)"
                :disabled="!item.enabled"
                aria-label="Run now"
                title="Run now"
                @click="run(item)"
              />
              <v-btn icon="mdi-pencil" variant="text" size="small" aria-label="Edit" title="Edit" @click="edit(item)" />
              <v-btn icon="mdi-delete" variant="text" size="small" color="error" aria-label="Delete" title="Delete" @click="toDelete = item" />
            </template>
          </template>
          <template #expanded-row="{ columns, item }">
            <tr>
              <td :colspan="columns.length">
                <CheckDetails :check-id="item.id" :version="item.lastCheckedAt || item.updatedAt" />
              </td>
            </tr>
          </template>
          <template #no-data>
            <div class="pa-6 text-center text-medium-emphasis">
              <template v-if="status || type || search">No checks match.</template>
              <template v-else>
                No checks yet. Add one to know when a DNS server stops answering, a portal page stops loading
                or a certificate is about to expire. A check can belong to a watched device or stand alone.
              </template>
            </div>
          </template>
        </v-data-table>
      </v-card>
    </v-container>

    <CheckFormDialog v-model="formOpen" :check="editing" @saved="onSaved" />

    <v-dialog v-model="bulkDelete" max-width="440">
      <v-card>
        <v-card-title>Delete {{ selected.length }} check{{ selected.length === 1 ? '' : 's' }}?</v-card-title>
        <v-card-text>The checks and their status history are removed. Their open alerts resolve.</v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="bulkDelete = false">Cancel</v-btn>
          <v-btn color="error" variant="flat" :loading="bulkBusy === 'delete'" @click="bulk('delete')">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog :model-value="Boolean(toDelete)" max-width="440" @update:model-value="toDelete = null">
      <v-card v-if="toDelete">
        <v-card-title>Delete {{ toDelete.name }}?</v-card-title>
        <v-card-text>The check and its status history are removed. Its open alert resolves.</v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="toDelete = null">Cancel</v-btn>
          <v-btn color="error" variant="flat" :loading="deleting" @click="remove">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import checksService from '@/services/checks.service'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import { usePhoneColumns } from '@/composables/usePhoneColumns'
import { timeAgo } from '@/models/activity'
import {
  CHECK_STATUSES, checkStatusInfo, checkTypeInfo, typeOptions, targetText, checkSummary, mergeChecks, bulkResultText
} from '@/models/checks'
import ActionButton from '@/components/common/ActionButton.vue'
import CheckFormDialog from '@/components/checks/CheckFormDialog.vue'
import CheckDetails from '@/components/checks/CheckDetails.vue'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const notifications = useNotificationsStore()
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

const rows = ref([])
const loading = ref(false)
const error = ref('')
const expanded = ref([])
const search = ref('')
const type = ref(null)
const status = ref(CHECK_STATUSES.includes(route.query.status) ? route.query.status : null)
const types = typeOptions()

const count = (s) => rows.value.filter((r) => r.status === s).length
const statCards = computed(() => [
  { key: 'up', status: 'up', label: 'Up', color: 'success', icon: 'mdi-check-circle', count: count('up') },
  { key: 'down', status: 'down', label: 'Down', color: 'error', icon: 'mdi-close-circle', count: count('down') },
  { key: 'degraded', status: 'degraded', label: 'Degraded', color: 'warning', icon: 'mdi-alert-circle', count: count('degraded') },
  { key: 'total', status: null, label: 'Checks', color: 'primary', icon: 'mdi-heart-pulse', count: rows.value.length }
])

const STATUS_ORDER = { down: 0, degraded: 1, unknown: 2, up: 3, paused: 4 }
const shown = computed(() => {
  const term = (search.value || '').trim().toLowerCase()
  return rows.value
    .filter((r) => !status.value || r.status === status.value)
    .filter((r) => !type.value || r.type === type.value)
    .filter((r) => !term || [r.name, r.host, r.target, r.device?.name, r.lastResult].some((v) => v && v.toLowerCase().includes(term)))
    .map((r) => ({ ...r, statusOrder: STATUS_ORDER[r.status] ?? 9 }))
})

const headers = [
  { title: 'Status', key: 'statusOrder', sortable: true, cellProps: { class: 'text-no-wrap' } },
  { title: 'Name', key: 'name', sortable: true },
  { title: 'Target', key: 'target', sortable: true },
  { title: 'Device', key: 'device', sortable: false },
  { title: 'Last result', key: 'lastResult', sortable: false },
  { title: 'Checked', key: 'lastCheckedAt', sortable: true, cellProps: { class: 'text-no-wrap' } },
  { title: 'Alerts', key: 'alertWhenFailing', sortable: false, cellProps: { class: 'text-no-wrap' } },
  { title: 'Actions', key: 'actions', sortable: false, fixed: 'end', cellProps: { class: 'text-no-wrap' } }
]
const shownHeaders = usePhoneColumns(computed(() => headers), ['statusOrder', 'name', 'lastResult', 'actions'])

function selectStatus(value) {
  status.value = value && status.value !== value ? value : null
  router.replace({ query: { ...route.query, status: status.value || undefined } })
}

let seq = 0
async function load() {
  const mine = ++seq
  loading.value = true
  try {
    const response = await checksService.list()
    if (mine !== seq) return
    rows.value = response.data || []
    error.value = ''
  } catch (e) {
    if (mine === seq) error.value = e.userMessage || 'Could not load the checks'
  } finally {
    if (mine === seq) loading.value = false
  }
}

const { on, off } = useWebSocket()
const onUpdated = (payload) => {
  rows.value = mergeChecks(rows.value, payload?.checks || [])
}
const onRemoved = (payload) => {
  const ids = payload?.ids || []
  rows.value = rows.value.filter((r) => !ids.includes(r.id))
  selected.value = selected.value.filter((id) => !ids.includes(id))
}
onMounted(() => {
  load()
  on('checks:updated', onUpdated)
  on('checks:removed', onRemoved)
})
onUnmounted(() => {
  off('checks:updated', onUpdated)
  off('checks:removed', onRemoved)
})

const formOpen = ref(false)
const editing = ref(null)
function add() {
  editing.value = null
  formOpen.value = true
}
function edit(item) {
  editing.value = rows.value.find((r) => r.id === item.id) || item
  formOpen.value = true
}
function onSaved(row) {
  rows.value = mergeChecks(rows.value, [row], { add: true })
  notifications.showSuccess(`Saved ${row.name}`)
}

const running = ref(new Set())
async function run(item) {
  running.value = new Set([...running.value, item.id])
  try {
    const row = await checksService.run(item.id)
    rows.value = mergeChecks(rows.value, [row])
    notifications.showSuccess(`${row.name}: ${checkStatusInfo(row.status).label}${row.lastResult ? `, ${row.lastResult}` : ''}`)
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not run the check')
  } finally {
    const next = new Set(running.value)
    next.delete(item.id)
    running.value = next
  }
}

// ---- Bulk actions ----
const BULK_BUTTONS = [
  { action: 'run', label: 'Run now', icon: 'mdi-play' },
  { action: 'pause', label: 'Pause', icon: 'mdi-pause' },
  { action: 'resume', label: 'Resume', icon: 'mdi-play-pause' },
  { action: 'alerts-on', label: 'Alerts on', icon: 'mdi-bell-outline' },
  { action: 'alerts-off', label: 'Alerts off', icon: 'mdi-bell-off-outline' },
  { action: 'delete', label: 'Delete', icon: 'mdi-delete', color: 'error' }
]
const selected = ref([])
const bulkBusy = ref(null)
const bulkDelete = ref(false)
async function bulk(action) {
  bulkBusy.value = action
  try {
    const result = await checksService.bulk(selected.value, action)
    const message = bulkResultText(result)
    if (result.skipped.length && !result.done) notifications.showWarning(message)
    else notifications.showSuccess(message)
    if (action === 'delete') {
      const gone = new Set(selected.value.filter((id) => !result.skipped.some((s) => s.id === id)))
      rows.value = rows.value.filter((r) => !gone.has(r.id))
      selected.value = []
      bulkDelete.value = false
    } else if (action !== 'run') {
      await load()
    }
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change the checks')
  } finally {
    bulkBusy.value = null
  }
}

const toDelete = ref(null)
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await checksService.remove(toDelete.value.id)
    rows.value = rows.value.filter((r) => r.id !== toDelete.value.id)
    notifications.showSuccess(`Deleted ${toDelete.value.name}`)
    toDelete.value = null
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not delete the check')
  } finally {
    deleting.value = false
  }
}
</script>

<style scoped>
.checks-search {
  min-width: 220px;
}
.checks-type {
  min-width: 170px;
}
@media (max-width: 599.98px) {
  .checks-search,
  .checks-type {
    min-width: 140px;
    flex: 1 1 140px;
  }
}
</style>
