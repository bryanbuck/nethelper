<template>
  <v-dialog v-model="show" max-width="520">
    <v-card>
      <v-card-title class="text-h6">Accept as baseline</v-card-title>
      <v-card-text v-if="target">
        <p class="text-body-2 mb-3">
          The backup of <strong>{{ target.deviceName }}</strong> from {{ new Date(target.backup.createdAt).toLocaleString() }}
          becomes its approved configuration. Later backups are compared with it, and an alert opens when one differs.
        </p>
        <v-alert v-if="target.backup.warning" type="warning" variant="tonal" density="compact" class="mb-3" data-test="warning">
          This backup is incomplete: {{ target.backup.warning }}
        </v-alert>
        <v-textarea
          v-model="note"
          label="Note (optional)"
          hint="Why this configuration is right, for whoever looks later"
          persistent-hint
          rows="2"
          auto-grow
          counter="500"
          maxlength="500"
        />
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-3">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="show = false">Cancel</v-btn>
        <v-btn color="primary" variant="flat" :loading="saving" data-test="accept" @click="submit">Accept</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
// Approves one backup the user is looking at as its device's baseline.
// Opened with `open({ deviceName, backup: { id, createdAt, warning } })`.
import { ref } from 'vue'
import backupService from '@/services/backup.service'
import { useNotificationsStore } from '@/stores/notifications'

const emit = defineEmits(['accepted'])
const notifications = useNotificationsStore()

const show = ref(false)
const target = ref(null)
const note = ref('')
const saving = ref(false)
const error = ref(null)

function open(value) {
  target.value = value
  note.value = ''
  error.value = null
  show.value = true
}

async function submit() {
  saving.value = true
  error.value = null
  try {
    const drift = await backupService.acceptBaseline(target.value.backup.id, note.value.trim())
    show.value = false
    notifications.showSuccess(`Baseline of ${target.value.deviceName} set`)
    emit('accepted', drift)
  } catch (err) {
    error.value = err.userMessage || err.message
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>
