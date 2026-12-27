<template>
  <v-dialog v-model="show" max-width="1100" :fullscreen="$vuetify.display.xs" scrollable>
    <v-card>
      <v-card-title class="d-flex align-center">
        <span class="text-truncate">Config drift{{ drift?.device ? `: ${drift.device.name}` : '' }}</span>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" aria-label="Close" @click="show = false" />
      </v-card-title>
      <v-card-text>
        <v-progress-linear v-if="loading" indeterminate color="primary" class="mb-3" />
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}</v-alert>
        <p v-if="drift && !drift.applicable" class="text-body-2">This device has no configuration of its own to compare.</p>
        <template v-else-if="drift">
          <div class="d-flex align-center flex-wrap ga-2 mb-2 text-body-2">
            <v-chip :color="state.color" :prepend-icon="state.icon" size="small" variant="tonal">{{ state.title }}</v-chip>
            {{ driftText(drift) }}
          </div>
          <p v-if="skippedText(drift)" class="text-body-2 text-medium-emphasis mb-1">{{ skippedText(drift) }}</p>
          <p v-if="drift.last" class="text-body-2 text-medium-emphasis mb-3">
            Baseline of {{ fmt(drift.baseline.backupAt) }} against the backup of {{ fmt(drift.last.backupAt) }}
            ({{ KIND_LABELS[drift.baseline.kind] }}). Lines that change by themselves, such as the software version, are left out.
          </p>

          <template v-if="drift.last?.state === 'drifted'">
            <p v-if="!canManage" class="text-body-2 text-medium-emphasis">Operators and admins can see which lines differ.</p>
            <v-alert v-else-if="diff?.tooLarge" type="info" variant="tonal" density="compact">
              The two are too different to compare line by line. Compare them on the Backups tab, or download both.
            </v-alert>
            <ConfigDiffViewer v-else-if="diff" :patch="diff.patch" :additions="diff.additions" :deletions="diff.deletions" :identical="diff.identical" />
          </template>

          <template v-if="drift.history.length">
            <h3 class="text-subtitle-2 mt-4">Baselines</h3>
            <v-list density="compact" class="wrap-lines">
              <v-list-item v-for="b in drift.history" :key="b.id">
                <v-list-item-title>
                  Backup of {{ fmt(b.backupAt) }}
                  <v-chip v-if="!b.replacedAt" size="x-small" color="primary" variant="tonal" class="ml-1">Current</v-chip>
                </v-list-item-title>
                <v-list-item-subtitle>
                  Accepted {{ fmt(b.acceptedAt) }}<template v-if="b.acceptedByName"> by {{ b.acceptedByName }}</template><template v-if="b.replacedAt">, until {{ fmt(b.replacedAt) }}</template><template v-if="b.note">: {{ b.note }}</template>
                </v-list-item-subtitle>
              </v-list-item>
            </v-list>
          </template>
        </template>
      </v-card-text>
      <v-card-actions v-if="canManage && drift?.applicable" class="flex-wrap">
        <template v-if="drift.baseline">
          <v-btn v-if="!removing" variant="text" color="error" data-test="remove" @click="removing = true">Remove baseline</v-btn>
          <template v-else>
            <span class="text-body-2">Stop comparing this device?</span>
            <v-btn variant="text" @click="removing = false">Keep</v-btn>
            <v-btn variant="text" color="error" :loading="saving" data-test="remove-confirm" @click="remove">Remove</v-btn>
          </template>
        </template>
        <v-spacer />
        <v-btn v-if="offer" color="primary" variant="flat" data-test="offer" @click="acceptDialog.open({ deviceName: drift.device.name, backup: offer })">
          {{ drift.last?.state === 'drifted' ? 'Accept this change' : 'Set baseline' }}
        </v-btn>
      </v-card-actions>
    </v-card>
    <BaselineAcceptDialog ref="acceptDialog" @accepted="onAccepted" />
  </v-dialog>
</template>

<script setup>
// One device's drift: what differs, who approved what, and accepting or
// removing a baseline. Opened with `open(deviceId)`.
import { ref, computed } from 'vue'
import backupService from '@/services/backup.service'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { acceptable, driftState, driftText, skippedText, KIND_LABELS } from '@/models/config-drift'
import ConfigDiffViewer from '@/components/backups/ConfigDiffViewer.vue'
import BaselineAcceptDialog from '@/components/backups/BaselineAcceptDialog.vue'

const emit = defineEmits(['changed', 'closed'])
const authStore = useAuthStore()
const notifications = useNotificationsStore()

const visible = ref(false)
const show = computed({
  get: () => visible.value,
  set: (value) => {
    visible.value = value
    if (!value) emit('closed')
  }
})
const deviceId = ref(null)
const drift = ref(null)
const diff = ref(null)
const loading = ref(false)
const error = ref(null)
const removing = ref(false)
const saving = ref(false)
const acceptDialog = ref(null)

const canManage = computed(() => ['admin', 'operator'].includes(authStore.user?.role))
const state = computed(() => driftState(drift.value?.state))
const fmt = (value) => new Date(value).toLocaleString()

// The change on screen when there is one: a newer backup that could not be
// compared is not approved unseen.
const offer = computed(() => {
  const { last, newestBackup } = drift.value || {}
  if (last?.state !== 'drifted') return drift.value ? acceptable(drift.value) : null
  return { id: last.backupId, createdAt: last.backupAt, warning: newestBackup?.id === last.backupId ? newestBackup.warning : null }
})

async function load(known = null) {
  const id = deviceId.value
  loading.value = true
  error.value = null
  removing.value = false
  diff.value = null
  try {
    const next = known || await backupService.getDeviceDrift(id)
    if (id !== deviceId.value) return
    drift.value = next
    if (canManage.value && next.last?.state === 'drifted') {
      const loaded = await backupService.getDriftDiff(id)
      if (id === deviceId.value) diff.value = loaded
    }
  } catch (err) {
    if (id === deviceId.value) error.value = err.userMessage || err.message
  } finally {
    if (id === deviceId.value) loading.value = false
  }
}

function open(id) {
  deviceId.value = id
  drift.value = null
  visible.value = true
  return load()
}

function onAccepted(next) {
  emit('changed')
  load(next)
}

async function remove() {
  saving.value = true
  try {
    const next = await backupService.removeBaseline(deviceId.value)
    notifications.showSuccess(`Baseline of ${drift.value.device.name} removed`)
    onAccepted(next)
  } catch (err) {
    error.value = err.userMessage || err.message
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>
