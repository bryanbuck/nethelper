<template>
  <div class="data-collection-settings">
    <div class="mb-4">
      <h2 class="text-h6 font-weight-bold mb-1">Data collection</h2>
      <p class="text-body-2 text-medium-emphasis mb-0">
        What NetHelper reads from switches in the background and how often, and how reports count days.
      </p>
    </div>

    <v-alert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-4">{{ loadError }}</v-alert>

    <v-card variant="outlined" :loading="loading">
      <v-card-title class="d-flex flex-wrap align-center ga-2">
        <v-icon>mdi-ethernet</v-icon>
        <span>Port Identity</span>
        <v-chip v-if="config" size="small" variant="tonal" :color="stateChip.color">{{ stateChip.label }}</v-chip>
      </v-card-title>
      <v-card-subtitle class="wrap-subtitle">
        Reads which devices are connected to each switch port (MAC, IP, VLAN, PoE) from the switches and their clouds.
        Port labels and notes are yours and work whether this is on or off.
      </v-card-subtitle>

      <v-card-text v-if="config">
        <v-alert v-if="config.serverDisabled" type="info" variant="tonal" density="compact" class="mb-4">
          Collection is turned off on the server (<code>PORT_CLIENTS_ENABLED=false</code>). The setting below takes
          effect once that is removed and NetHelper is restarted.
        </v-alert>

        <div class="d-flex flex-wrap align-center ga-4">
          <v-switch
            v-model="form.enabled"
            color="primary"
            hide-details
            label="Collect connected devices"
          />
          <v-select
            v-model="form.intervalMs"
            class="interval-select"
            :items="intervalItems"
            :disabled="!form.enabled"
            label="Read every"
            density="compact"
            variant="outlined"
            hide-details
          />
        </div>
        <p class="text-caption text-medium-emphasis mt-3 mb-0">
          Each read signs in to every switch that is read directly (AOS-S, Cisco IOS and Junos over SSH or NETCONF,
          AOS-CX over REST), so a shorter interval means more sign-ins in the switches' own logs.
          While collection is off, the Ports tab keeps what it has and marks it stale.
        </p>

        <v-divider class="my-4" />

        <div class="text-body-2">
          <template v-if="config.stored.clients || config.stored.switches">
            {{ config.stored.clients }} connected device{{ config.stored.clients === 1 ? '' : 's' }} stored from
            {{ config.stored.switches }} switch{{ config.stored.switches === 1 ? '' : 'es' }}<template v-if="config.stored.lastSuccessAt">, last read {{ timeAgo(config.stored.lastSuccessAt) }}</template>.
          </template>
          <template v-else>Nothing collected yet.</template>
        </div>
      </v-card-text>

      <v-card-actions v-if="config" class="flex-wrap ga-2 px-4 pb-4">
        <v-btn color="primary" variant="flat" :disabled="!dirty" :loading="saving" @click="save">Save</v-btn>
        <v-spacer />
        <v-btn
          color="error"
          variant="text"
          prepend-icon="mdi-delete-outline"
          :disabled="!config.stored.clients && !config.stored.switches"
          @click="purgeOpen = true"
        >
          Delete collected devices
        </v-btn>
      </v-card-actions>
    </v-card>

    <ReportSettings />

    <v-dialog v-model="purgeOpen" max-width="480">
      <v-card>
        <v-card-title>Delete collected devices?</v-card-title>
        <v-card-text>
          This removes every connected device NetHelper has stored for every switch port, and their history.
          Port labels, notes and note history are kept.
          <template v-if="config?.active"> Collection is on, so the next read fills the ports again.</template>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="purgeOpen = false">Cancel</v-btn>
          <v-btn color="error" variant="flat" :loading="purging" @click="purge">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import ReportSettings from '@/components/settings/ReportSettings.vue'
import portsService from '@/services/ports.service'
import { useNotificationsStore } from '@/stores/notifications'
import { timeAgo } from '@/models/activity'
import { intervalItemsFor } from '@/models/port-clients'

const notifications = useNotificationsStore()

const config = ref(null)
const form = reactive({ enabled: true, intervalMs: 1800000 })
const loading = ref(false)
const saving = ref(false)
const purging = ref(false)
const purgeOpen = ref(false)
const loadError = ref('')

const intervalItems = computed(() => intervalItemsFor(form.intervalMs, config.value?.limits))
const dirty = computed(() => !!config.value
  && (form.enabled !== config.value.enabled || form.intervalMs !== config.value.intervalMs))

const stateChip = computed(() => {
  if (config.value.active) return { label: 'On', color: 'success' }
  return { label: config.value.serverDisabled ? 'Off on the server' : 'Off', color: 'grey' }
})

function apply(data) {
  config.value = data
  form.enabled = data.enabled
  form.intervalMs = data.intervalMs
}

async function load() {
  loading.value = true
  try {
    apply(await portsService.getCollectionSettings())
    loadError.value = ''
  } catch (error) {
    loadError.value = error.userMessage || 'Failed to load the collection settings'
  } finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  try {
    apply(await portsService.saveCollectionSettings({ enabled: form.enabled, intervalMs: form.intervalMs }))
    notifications.showSuccess('Collection settings saved')
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to save the collection settings')
  } finally {
    saving.value = false
  }
}

async function purge() {
  purging.value = true
  try {
    const result = await portsService.deleteCollectedClients()
    purgeOpen.value = false
    notifications.showSuccess(`Deleted ${result.clients} collected device${result.clients === 1 ? '' : 's'}`, { history: true })
    await load()
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to delete the collected devices')
  } finally {
    purging.value = false
  }
}

onMounted(load)
</script>

<style scoped lang="scss">
.interval-select {
  max-width: 220px;
  min-width: 180px;
}
.wrap-subtitle {
  white-space: normal;
}
@media (max-width: $phone-max) {
  .interval-select {
    max-width: none;
    flex: 1 1 100%;
  }
}
</style>
