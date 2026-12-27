<template>
  <v-card>
    <v-card-title class="d-flex align-center flex-wrap ga-2">
      <span>Config Drift</span>
      <v-spacer />
      <v-text-field
        v-model="search"
        label="Search"
        prepend-inner-icon="mdi-magnify"
        density="compact"
        hide-details
        clearable
        class="drift-search"
      />
      <ActionButton
        v-if="canManage"
        color="primary"
        icon="mdi-check-decagram-outline"
        label="Set Baselines"
        :disabled="!rows.length"
        @click="bulkDialog.open(rows)"
      />
    </v-card-title>
    <v-card-subtitle class="text-wrap pb-2">
      Each device's newest backup against the one approved as its baseline. Nothing is compared, and nothing alerts,
      until a baseline is set.
    </v-card-subtitle>

    <div class="d-flex flex-wrap ga-2 px-4 pb-3">
      <v-chip
        v-for="s in DRIFT_STATES"
        :key="s.value"
        :color="s.color"
        :variant="stateFilter === s.value ? 'flat' : 'tonal'"
        :prepend-icon="s.icon"
        :aria-pressed="stateFilter === s.value"
        :data-state="s.value"
        size="small"
        @click="emit('update:stateFilter', stateFilter === s.value ? null : s.value)"
      >
        {{ s.title }} {{ counts[s.value] ?? 0 }}
      </v-chip>
    </div>

    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mx-4 mb-3">{{ error }}</v-alert>

    <v-data-table :headers="shownHeaders" :items="shown" :loading="loading" item-value="device.id" :items-per-page="25" hover @click:row="(_e, { item }) => driftDialog.open(item.device.id)">
      <template #[`item.device.name`]="{ item }">
        <router-link :to="`/devices/${item.device.id}`" class="font-weight-medium" @click.stop>{{ item.device.name }}</router-link>
        <div v-if="item.device.location" class="text-caption text-medium-emphasis">{{ item.device.location }}</div>
      </template>
      <template #[`item.state`]="{ item }">
        <v-chip :color="driftState(item.state).color" :prepend-icon="driftState(item.state).icon" size="small" variant="tonal">
          {{ driftState(item.state).title }}
        </v-chip>
        <div class="text-caption text-medium-emphasis drift-text">{{ driftText(item) }}</div>
      </template>
      <template #[`item.baseline.acceptedAt`]="{ item }">
        <template v-if="item.baseline">
          {{ new Date(item.baseline.acceptedAt).toLocaleDateString() }}
          <div class="text-caption text-medium-emphasis drift-text">{{ [item.baseline.acceptedByName, item.baseline.note].filter(Boolean).join(': ') }}</div>
        </template>
        <span v-else>—</span>
      </template>
      <template #[`item.newestBackup.createdAt`]="{ item }">
        <span v-if="item.newestBackup" :title="new Date(item.newestBackup.createdAt).toLocaleString()">{{ timeAgo(item.newestBackup.createdAt) }}</span>
        <span v-else>Never</span>
      </template>
      <template #[`item.actions`]="{ item }">
        <v-btn size="small" variant="text" @click.stop="driftDialog.open(item.device.id)">
          {{ item.state === 'drifted' && canManage ? 'Review' : 'Details' }}
        </v-btn>
        <v-btn
          v-if="canManage && !item.baseline && item.newestBackup"
          size="small"
          variant="text"
          color="primary"
          @click.stop="acceptDialog.open({ deviceName: item.device.name, backup: item.newestBackup })"
        >
          Set baseline
        </v-btn>
      </template>
      <template #no-data>
        <div class="text-center pa-6 text-medium-emphasis">
          {{ rows.length ? 'No device matches the filter.' : 'No devices with a configuration of their own.' }}
        </div>
      </template>
    </v-data-table>
    <p v-if="leftOut" class="text-caption text-medium-emphasis px-4 pb-3">
      {{ leftOut }} device{{ leftOut === 1 ? '' : 's' }} left out: no configuration of their own to back up (access points are configured in the cloud, see Cloud Scopes).
    </p>

    <DriftDialog ref="driftDialog" @changed="load" @closed="emit('closed')" />
    <BaselineAcceptDialog ref="acceptDialog" @accepted="load" />
    <BaselineBulkDialog ref="bulkDialog" @accepted="load" />
  </v-card>
</template>

<script setup>
// The Drift tab of the Config Backups page.
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import backupService from '@/services/backup.service'
import { useAuthStore } from '@/stores/auth'
import { useWebSocket } from '@/composables/useWebSocket'
import { usePhoneColumns } from '@/composables/usePhoneColumns'
import { timeAgo } from '@/models/activity'
import { DRIFT_STATES, driftState, driftText, filterDrift } from '@/models/config-drift'
import ActionButton from '@/components/common/ActionButton.vue'
import DriftDialog from '@/components/backups/DriftDialog.vue'
import BaselineAcceptDialog from '@/components/backups/BaselineAcceptDialog.vue'
import BaselineBulkDialog from '@/components/backups/BaselineBulkDialog.vue'

const props = defineProps({
  stateFilter: { type: String, default: null },
  // A device to open at once (a link from its alert or Activity item).
  deviceId: { type: String, default: null }
})
const emit = defineEmits(['update:stateFilter', 'closed'])

const authStore = useAuthStore()
const canManage = computed(() => ['admin', 'operator'].includes(authStore.user?.role))

const rows = ref([])
const counts = ref({})
const leftOut = ref(0)
const loading = ref(false)
const error = ref(null)
const search = ref('')
const driftDialog = ref(null)
const acceptDialog = ref(null)
const bulkDialog = ref(null)

const shown = computed(() => filterDrift(rows.value, { state: props.stateFilter, search: search.value }))

const NO_WRAP = { class: 'text-no-wrap' }
const headers = [
  { title: 'Device', key: 'device.name' },
  { title: 'State', key: 'state' },
  { title: 'Baseline', key: 'baseline.acceptedAt' },
  { title: 'Last backup', key: 'newestBackup.createdAt', cellProps: NO_WRAP },
  { title: 'Actions', key: 'actions', sortable: false, align: 'end', cellProps: NO_WRAP }
]
const shownHeaders = usePhoneColumns(headers, ['device.name', 'state', 'actions'])

async function load() {
  loading.value = true
  error.value = null
  try {
    const data = await backupService.getDrift()
    rows.value = data.devices
    counts.value = data.counts
    leftOut.value = data.leftOut
  } catch (err) {
    error.value = err.userMessage || err.message
  } finally {
    loading.value = false
  }
}

// A run over many devices reports each one: reload once it goes quiet.
const { on, off } = useWebSocket()
let timer = null
const reloadSoon = () => {
  clearTimeout(timer)
  timer = setTimeout(load, 2000)
}
on('backup:completed', reloadSoon)
onMounted(() => {
  load()
  watch(() => props.deviceId, (id) => { if (id) driftDialog.value.open(id) }, { immediate: true })
})
onUnmounted(() => {
  clearTimeout(timer)
  off('backup:completed', reloadSoon)
})
</script>

<style scoped>
.drift-search {
  max-width: 260px;
}

.drift-text {
  white-space: normal;
}
</style>
