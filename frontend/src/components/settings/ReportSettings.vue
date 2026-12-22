<template>
  <v-card variant="outlined" :loading="loading" class="mt-4">
    <v-card-title class="d-flex flex-wrap align-center ga-2">
      <v-icon>mdi-file-chart-outline</v-icon>
      <span>Reports</span>
    </v-card-title>
    <v-card-subtitle class="wrap-subtitle">The time zone in which report days and months begin and end, for everyone.</v-card-subtitle>
    <v-card-text>
      <v-alert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-4">{{ loadError }}</v-alert>
      <template v-if="config">
        <v-autocomplete v-model="timeZone" :items="zones" label="Time zone" density="compact" variant="outlined" hide-details class="zone-select" />
        <p class="text-caption text-medium-emphasis mt-3 mb-0">
          Days already recorded keep the boundaries they had, and the day of a change can be a mix of both.
        </p>
      </template>
    </v-card-text>
    <v-card-actions v-if="config" class="px-4 pb-4">
      <v-btn color="primary" variant="flat" :disabled="!dirty" :loading="saving" @click="save">Save</v-btn>
    </v-card-actions>
  </v-card>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import reportsService from '@/services/reports.service'
import { useNotificationsStore } from '@/stores/notifications'

const SERVER = 'server'
const notifications = useNotificationsStore()
const config = ref(null)
const timeZone = ref(SERVER)
const loading = ref(false)
const saving = ref(false)
const loadError = ref('')

const zones = computed(() => {
  const names = Intl.supportedValuesOf('timeZone')
  const stored = config.value?.timeZone
  return [
    { value: SERVER, title: `The server's (${config.value?.serverTimeZone})` },
    ...[...new Set(['UTC', ...(stored ? [stored] : []), ...names])].map((z) => ({ value: z, title: z }))
  ]
})
const dirty = computed(() => Boolean(timeZone.value) && timeZone.value !== (config.value?.timeZone || SERVER))

function apply (data) {
  config.value = data
  timeZone.value = data.timeZone || SERVER
}

async function save () {
  saving.value = true
  try {
    apply(await reportsService.saveConfig(timeZone.value === SERVER ? null : timeZone.value))
    notifications.showSuccess('Report settings saved')
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to save the report settings')
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  loading.value = true
  try {
    apply(await reportsService.getConfig())
  } catch (error) {
    loadError.value = error.userMessage || 'Failed to load the report settings'
  } finally {
    loading.value = false
  }
})
</script>

<style scoped>
.zone-select {
  max-width: 360px;
}

.wrap-subtitle {
  white-space: normal;
}
</style>
