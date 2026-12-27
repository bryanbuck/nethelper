<template>
  <v-col v-if="drift?.applicable && drift.baseline" cols="12" md="6">
    <v-card class="fill-height">
      <v-card-title class="d-flex flex-wrap align-center justify-space-between column-gap-4">
        <div>
          <v-icon start>mdi-check-decagram-outline</v-icon>
          Config Drift
        </div>
        <v-chip :color="state.color" :prepend-icon="state.icon" size="small" variant="tonal">{{ state.title }}</v-chip>
      </v-card-title>
      <v-divider />
      <v-card-text>
        <p class="text-body-2 mb-1">{{ driftText(drift) }}</p>
        <p v-if="skippedText(drift)" class="text-caption text-medium-emphasis mb-1">{{ skippedText(drift) }}</p>
        <p class="text-caption text-medium-emphasis mb-0">
          Baseline accepted {{ timeAgo(drift.baseline.acceptedAt) }}<template v-if="drift.baseline.acceptedByName"> by {{ drift.baseline.acceptedByName }}</template><template v-if="drift.baseline.note">: {{ drift.baseline.note }}</template>
        </p>
        <v-btn size="small" variant="tonal" class="mt-3" @click="driftDialog.open(deviceId)">
          {{ drift.state === 'drifted' && canEdit ? 'Review changes' : 'Details' }}
        </v-btn>
      </v-card-text>
    </v-card>
    <DriftDialog ref="driftDialog" @changed="load" />
  </v-col>
</template>

<script setup>
// The device's config against its approved baseline. Hidden until it has one
// (drift is optional; the first is set on the Config Backups page), and when
// the state can't be read.
import { ref, computed, watch, onUnmounted } from 'vue'
import backupService from '@/services/backup.service'
import { useWebSocket } from '@/composables/useWebSocket'
import { timeAgo } from '@/models/activity'
import { driftState, driftText, skippedText } from '@/models/config-drift'
import DriftDialog from '@/components/backups/DriftDialog.vue'

const props = defineProps({
  deviceId: { type: String, required: true },
  canEdit: { type: Boolean, default: false }
})

const drift = ref(null)
const driftDialog = ref(null)
const state = computed(() => driftState(drift.value?.state))

async function load() {
  const id = props.deviceId
  const next = await backupService.getDeviceDrift(id).catch(() => null)
  if (id === props.deviceId) drift.value = next
}
watch(() => props.deviceId, () => { drift.value = null; load() }, { immediate: true })

const { on, off } = useWebSocket()
const onBackup = (event) => { if (event?.deviceId === props.deviceId) load() }
on('backup:completed', onBackup)
onUnmounted(() => off('backup:completed', onBackup))
</script>
