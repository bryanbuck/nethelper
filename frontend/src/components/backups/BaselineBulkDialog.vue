<template>
  <v-dialog v-model="show" max-width="760" :fullscreen="$vuetify.display.xs" scrollable>
    <v-card>
      <v-card-title class="text-h6">{{ result ? 'Baselines set' : 'Set baselines' }}</v-card-title>
      <v-card-text v-if="result">
        <p class="text-body-2">{{ result.accepted.length }} of {{ result.accepted.length + result.skipped.length }} accepted.</p>
        <v-list v-if="result.skipped.length" density="compact" class="wrap-lines">
          <v-list-item v-for="s in result.skipped" :key="s.backupId" :title="s.deviceName || 'Unknown device'" :subtitle="s.reason" />
        </v-list>
      </v-card-text>
      <v-card-text v-else>
        <p class="text-body-2 text-medium-emphasis mb-3">
          Accepts the newest backup of each ticked device as its approved configuration. Devices without a baseline are ticked;
          tick a device that already has one only after you have looked at what changed on it.
        </p>
        <v-data-table
          v-model="selected"
          :headers="headers"
          :items="offered"
          item-value="backupId"
          show-select
          select-strategy="all"
          density="compact"
          :items-per-page="25"
        >
          <template #[`item.name`]="{ item }">
            {{ item.name }}
            <div v-if="item.warning" class="text-caption text-warning"><v-icon icon="mdi-alert" size="x-small" /> {{ item.warning }}</div>
          </template>
          <template #[`item.state`]="{ item }">
            <v-chip size="x-small" variant="tonal" :color="driftState(item.state).color">
              {{ driftState(item.state).title }}
            </v-chip>
          </template>
          <template #[`item.createdAt`]="{ item }">{{ new Date(item.createdAt).toLocaleString() }}</template>
        </v-data-table>
        <p v-if="left.length" class="text-caption text-medium-emphasis mt-3" data-test="left">
          Not offered: {{ left.map((r) => `${r.device.name} (${r.newestBackup ? 'its newest backup is the baseline' : (r.obstacle || 'never backed up')})`).join(', ') }}.
        </p>
        <v-text-field v-model="note" label="Note for all of them (optional)" maxlength="500" density="compact" hide-details class="mt-4" />
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-3">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="show = false">{{ result ? 'Close' : 'Cancel' }}</v-btn>
        <v-btn
          v-if="!result"
          color="primary"
          variant="flat"
          :loading="saving"
          :disabled="!selected.length"
          data-test="accept"
          @click="submit"
        >
          Accept {{ selected.length }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
// Baselines for many devices at once. It sends the backups it listed, not
// "the newest": one taken meanwhile is not approved unseen.
import { ref } from 'vue'
import backupService from '@/services/backup.service'
import { acceptable, driftState } from '@/models/config-drift'

const emit = defineEmits(['accepted'])

const NO_WRAP = { class: 'text-no-wrap' }
const headers = [
  { title: 'Device', key: 'name' },
  { title: 'Now', key: 'state', cellProps: NO_WRAP },
  { title: 'Newest backup', key: 'createdAt', cellProps: NO_WRAP }
]

const show = ref(false)
const offered = ref([])
const left = ref([])
const selected = ref([])
const note = ref('')
const saving = ref(false)
const error = ref(null)
const result = ref(null)

/** @param {object[]} rows - the Drift tab's devices */
function open(rows) {
  offered.value = rows.filter(acceptable).map((r) => ({
    backupId: r.newestBackup.id, createdAt: r.newestBackup.createdAt, warning: r.newestBackup.warning,
    name: r.device.name, state: r.state, hasBaseline: Boolean(r.baseline)
  }))
  left.value = rows.filter((r) => !acceptable(r))
  selected.value = offered.value.filter((o) => !o.hasBaseline).map((o) => o.backupId)
  note.value = ''
  error.value = null
  result.value = null
  show.value = true
}

async function submit() {
  saving.value = true
  error.value = null
  try {
    result.value = await backupService.acceptBaselines(selected.value, note.value.trim())
    emit('accepted')
  } catch (err) {
    error.value = err.userMessage || err.message
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>
