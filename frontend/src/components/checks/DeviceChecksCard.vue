<template>
  <!-- A device's service checks on its Overview. Operators and admins can add
       one on this device; viewers see the card only when it has checks. -->
  <v-row v-if="checks.length || canEdit" class="mt-4">
    <v-col cols="12">
      <v-card>
        <v-card-title class="d-flex flex-wrap align-center ga-2">
          <v-icon start>mdi-heart-pulse</v-icon>
          Checks
          <v-chip v-if="chip" size="small" variant="tonal" :color="chip.color">{{ chip.text }}</v-chip>
          <v-spacer />
          <v-btn v-if="checks.length" variant="text" size="small" to="/checks">All checks</v-btn>
          <v-btn v-if="canEdit" variant="tonal" size="small" color="primary" prepend-icon="mdi-plus" @click="add">Add check</v-btn>
        </v-card-title>
        <v-divider />
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="ma-3">{{ error }}</v-alert>
        <v-card-text v-if="!checks.length && !error" class="text-body-2 text-medium-emphasis">
          Nothing checks this device's services yet. Add a check to know when, for example, its web page,
          DNS service or certificate stops working, not only whether it answers ping.
        </v-card-text>
        <v-list v-else density="compact" class="wrap-lines">
          <v-list-item v-for="check in checks" :key="check.id">
            <template #prepend>
              <v-icon :color="checkStatusInfo(check.status).color" :icon="checkStatusInfo(check.status).icon" :title="checkStatusInfo(check.status).label" />
            </template>
            <v-list-item-title>
              {{ check.name }}
              <span class="text-caption text-medium-emphasis">· {{ checkTypeLabel(check.type) }} · {{ targetText(check) }}</span>
              <v-chip v-if="check.decidesStatus" size="x-small" variant="tonal" color="primary" class="ml-1" title="This check decides the device's status">Decides status</v-chip>
            </v-list-item-title>
            <v-list-item-subtitle>
              {{ check.lastResult || (check.enabled ? 'Waiting for the first run' : 'Turned off') }}
              <template v-if="check.lastCheckedAt">&middot; {{ timeAgo(check.lastCheckedAt) }}</template>
            </v-list-item-subtitle>
            <template v-if="canEdit" #append>
              <v-btn
                icon="mdi-play"
                variant="text"
                size="small"
                :disabled="!check.enabled"
                :loading="running === check.id"
                aria-label="Run now"
                title="Run now"
                @click="run(check)"
              />
              <v-btn icon="mdi-pencil" variant="text" size="small" aria-label="Edit" title="Edit" @click="edit(check)" />
            </template>
          </v-list-item>
        </v-list>
      </v-card>
    </v-col>
  </v-row>

  <CheckFormDialog v-model="formOpen" :check="editing" :device-id="deviceId" @saved="onSaved" />
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import checksService from '@/services/checks.service'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import { timeAgo } from '@/models/activity'
import { checkStatusInfo, checkTypeLabel, targetText, deviceChecksChip, mergeChecks } from '@/models/checks'
import CheckFormDialog from './CheckFormDialog.vue'

const props = defineProps({
  deviceId: { type: String, required: true },
  canEdit: { type: Boolean, default: false }
})

const notifications = useNotificationsStore()
const checks = ref([])
const error = ref('')
const chip = computed(() => deviceChecksChip(checks.value))

let seq = 0
async function load() {
  const mine = ++seq
  try {
    const response = await checksService.list({ deviceId: props.deviceId })
    if (mine !== seq) return
    checks.value = response.data || []
    error.value = ''
  } catch (e) {
    if (mine === seq) error.value = e.userMessage || 'Could not load the checks'
  }
}
watch(() => props.deviceId, load, { immediate: true })

const { on, off } = useWebSocket()
const onUpdated = (payload) => {
  const mine = (payload?.checks || []).filter((c) => c.deviceId === props.deviceId)
  const moved = (payload?.checks || []).some((c) => c.deviceId !== props.deviceId && checks.value.some((r) => r.id === c.id))
  if (moved) return load()
  if (mine.length) checks.value = mergeChecks(checks.value, mine, { add: true })
  return undefined
}
const onRemoved = (payload) => {
  const ids = payload?.ids || []
  checks.value = checks.value.filter((c) => !ids.includes(c.id))
}
on('checks:updated', onUpdated)
on('checks:removed', onRemoved)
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
function edit(check) {
  editing.value = check
  formOpen.value = true
}
function onSaved(row) {
  if (row.deviceId === props.deviceId) checks.value = mergeChecks(checks.value, [row], { add: true })
  else checks.value = checks.value.filter((c) => c.id !== row.id)
  notifications.showSuccess(`Saved ${row.name}`)
}

const running = ref(null)
async function run(check) {
  running.value = check.id
  try {
    const row = await checksService.run(check.id)
    checks.value = mergeChecks(checks.value, [row])
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not run the check')
  } finally {
    running.value = null
  }
}
</script>
