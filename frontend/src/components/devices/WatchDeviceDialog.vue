<template>
  <!-- Watch a device (ping only): by hand, from discovered hosts, from a
       switch-port sighting, or editing one already watched. -->
  <v-dialog
    :model-value="modelValue"
    max-width="560"
    :fullscreen="$vuetify.display.xs"
    persistent
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-card>
      <v-card-title class="d-flex align-center ga-2">
        <v-icon>mdi-eye-outline</v-icon>
        <span>{{ title }}</span>
      </v-card-title>

      <!-- After watching one device: offer a service check on it -->
      <template v-if="added">
        <v-card-text>
          <v-alert type="success" variant="tonal" density="compact" class="mb-3">Watching {{ added.name }}. NetHelper pings it from now on.</v-alert>
          <p class="text-body-2">
            Ping only says it answers. Add a service check to know the service on it works too: its web page loads,
            its certificate is valid, its mail or SSH greets.
          </p>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="$emit('update:modelValue', false)">Done</v-btn>
          <v-btn color="primary" variant="flat" prepend-icon="mdi-heart-plus-outline" @click="checkOpen = true">Add a check</v-btn>
        </v-card-actions>
      </template>

      <v-card-text v-if="!added">
        <p class="text-body-2 text-medium-emphasis mb-4">
          A watched device is only pinged: NetHelper keeps its availability over time and where it is plugged in.
          Nothing signs in to it.
        </p>

        <v-alert v-if="bulk" type="info" variant="tonal" density="compact" class="mb-4">
          {{ discovered.length }} discovered hosts will be watched, each named after its hostname or address.
          <div v-if="form.category === GUESS_EACH" class="mt-1">Categories: {{ guessSummary }}</div>
        </v-alert>

        <v-form ref="formRef" @submit.prevent="save">
          <v-row dense>
            <v-col v-if="!bulk" cols="12" sm="6">
              <v-text-field
                v-model="form.name"
                label="Name"
                variant="outlined"
                :rules="[rules.required]"
                autofocus
              />
            </v-col>
            <v-col cols="12" :sm="bulk ? 12 : 6">
              <v-select
                v-model="form.category"
                label="Category"
                :items="bulk ? bulkCategories : categories"
                variant="outlined"
              >
                <template #item="{ props: itemProps, item }">
                  <v-list-item v-bind="itemProps" :prepend-icon="item.raw.icon" />
                </template>
              </v-select>
            </v-col>
            <v-col v-if="!bulk" cols="12" sm="6">
              <v-text-field
                v-model="form.ipAddress"
                label="IP Address"
                variant="outlined"
                :readonly="fromDiscovery"
                :rules="[rules.required, rules.ip]"
                :hint="fromDiscovery ? 'The address the scan found' : 'The address NetHelper pings'"
                persistent-hint
              />
            </v-col>
            <v-col v-if="!bulk" cols="12" sm="6">
              <v-text-field
                v-model="form.macAddress"
                label="MAC Address"
                variant="outlined"
                :readonly="fromDiscovery"
                :rules="[rules.mac]"
                hint="Optional. With it, the switch port is shown and the address follows the device"
                persistent-hint
              />
            </v-col>
            <v-col v-if="!bulk" cols="12" sm="6">
              <v-text-field v-model="form.model" label="Model" variant="outlined" hint="Optional" persistent-hint />
            </v-col>
            <v-col cols="12" :sm="bulk ? 12 : 6">
              <v-text-field v-model="form.location" label="Location" variant="outlined" hint="Optional" persistent-hint />
            </v-col>
            <v-col cols="12">
              <v-switch
                v-model="form.alertWhenOffline"
                color="primary"
                label="Alert when offline"
                hide-details
              />
              <div class="text-caption text-medium-emphasis">
                Off: outages are only recorded in its history. On: an alert opens when it stays offline.
              </div>
              <v-select
                v-if="form.alertWhenOffline"
                v-model="form.alertDelay"
                :items="ALERT_DELAY_OPTIONS"
                item-title="title"
                item-value="value"
                label="Alert"
                variant="outlined"
                class="mt-4"
                :hint="ALERT_DELAY_OPTIONS.find((o) => o.value === form.alertDelay)?.subtitle"
                persistent-hint
              >
                <template #item="{ props: itemProps, item }">
                  <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" />
                </template>
              </v-select>
            </v-col>
          </v-row>
        </v-form>

        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-3">{{ error }}</v-alert>
      </v-card-text>

      <v-card-actions v-if="!added">
        <v-spacer />
        <v-btn variant="text" :disabled="saving" @click="$emit('update:modelValue', false)">Cancel</v-btn>
        <v-btn color="primary" variant="flat" :loading="saving" @click="save">{{ device ? 'Save' : 'Watch' }}</v-btn>
      </v-card-actions>
    </v-card>
    <CheckFormDialog v-model="checkOpen" :seed="checkSeed" @saved="onCheckSaved" />
  </v-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import deviceService from '@/services/device.service'
import discoveryService from '@/services/discovery.service'
import { useNotificationsStore } from '@/stores/notifications'
import CheckFormDialog from '@/components/checks/CheckFormDialog.vue'
import { WATCHED_TYPE, categoryOptions, guessCategory, ALERT_DELAY_OPTIONS, delayToPicker, pickerToDelay } from '@/models/watched-devices'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  // Edit this watched device (omit to add one)
  device: { type: Object, default: null },
  // Starting values for a new one: { name, ipAddress, macAddress, hostname, vendor, profile }
  seed: { type: Object, default: null },
  // Discovered hosts to watch ([{ id, ipAddress, macAddress, hostname, vendor }]); several = bulk
  discovered: { type: Array, default: () => [] }
})
const emit = defineEmits(['update:modelValue', 'watched', 'saved'])

const notifications = useNotificationsStore()
const categories = categoryOptions()
// Bulk only: each host keeps its own guess (vendor, hostname) instead of one category for all
const GUESS_EACH = 'guess-each'
const bulkCategories = [{ value: GUESS_EACH, title: 'Guess for each host', icon: 'mdi-auto-fix' }, ...categories]
const guessGroups = () => {
  const groups = {}
  for (const host of props.discovered) (groups[guessCategory(host)] ||= []).push(host.id)
  return groups
}
const guessSummary = computed(() => Object.entries(guessGroups())
  .map(([category, ids]) => `${ids.length} ${categories.find((c) => c.value === category)?.title || category}`)
  .join(', '))
const formRef = ref(null)
const form = ref({})
const saving = ref(false)
const error = ref('')
// The device just watched (one, not bulk): the dialog then offers a check on it.
const added = ref(null)
const checkOpen = ref(false)
const checkSeed = computed(() => added.value && {
  deviceId: added.value.id, name: added.value.name, openPorts: props.discovered[0]?.openPorts || []
})
const onCheckSaved = (row) => {
  notifications.showSuccess(`Added the check ${row.name}`)
  emit('update:modelValue', false)
}

const bulk = computed(() => !props.device && props.discovered.length > 1)
const fromDiscovery = computed(() => !props.device && props.discovered.length === 1)
const title = computed(() => {
  if (props.device) return 'Edit watched device'
  return bulk.value ? `Watch ${props.discovered.length} devices` : 'Watch a device'
})

const IP = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:]*$/i
const MAC = /^(?:[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})$/i
const rules = {
  required: (v) => Boolean(String(v || '').trim()) || 'Required',
  ip: (v) => IP.test(String(v || '').trim()) || 'Enter a valid IP address',
  mac: (v) => !v || MAC.test(String(v).trim()) || 'Enter a valid MAC address'
}

watch(() => props.modelValue, (open) => {
  if (!open) return
  error.value = ''
  added.value = null
  const d = props.device
  const one = props.discovered.length === 1 ? props.discovered[0] : null
  const seed = d || one || props.seed || {}
  form.value = {
    name: d?.name || seed.name || seed.hostname || seed.ipAddress || '',
    category: d?.category || (props.discovered.length > 1 ? GUESS_EACH : guessCategory(seed)),
    ipAddress: seed.ipAddress || '',
    macAddress: seed.macAddress || '',
    model: d?.model || '',
    location: d?.location || '',
    alertWhenOffline: d?.alertWhenOffline === true,
    alertDelay: delayToPicker(d?.alertDelaySeconds)
  }
}, { immediate: true })

async function save() {
  const { valid } = await formRef.value.validate()
  if (!valid) return
  saving.value = true
  error.value = ''
  const f = form.value
  try {
    if (props.device) {
      const response = await deviceService.updateDevice(props.device.id, {
        name: f.name.trim(), category: f.category, ipAddress: f.ipAddress.trim(), macAddress: f.macAddress.trim(),
        model: f.model.trim(), location: f.location.trim(), alertWhenOffline: f.alertWhenOffline, alertDelaySeconds: pickerToDelay(f.alertDelay)
      })
      notifications.showSuccess(`${f.name} saved`)
      emit('saved', response.data)
    } else if (bulk.value) {
      const groups = f.category === GUESS_EACH ? guessGroups() : { [f.category]: props.discovered.map((h) => h.id) }
      const result = { watched: [], failed: [] }
      for (const [category, ids] of Object.entries(groups)) {
        const part = await discoveryService.watchDevices(ids, { ...f, category, alertDelaySeconds: pickerToDelay(f.alertDelay) })
        result.watched.push(...part.watched)
        result.failed.push(...part.failed)
      }
      report(result)
      emit('watched', result)
    } else if (fromDiscovery.value) {
      const response = await discoveryService.importDevice(props.discovered[0].id, {
        type: WATCHED_TYPE, name: f.name.trim(), category: f.category, alertWhenOffline: f.alertWhenOffline, alertDelaySeconds: pickerToDelay(f.alertDelay),
        ...(f.model.trim() && { model: f.model.trim() }), ...(f.location.trim() && { location: f.location.trim() })
      })
      notifications.showSuccess(`Now watching ${response.data.name}`)
      emit('watched', { watched: [response.data], failed: [] })
      added.value = response.data?.type === WATCHED_TYPE ? response.data : null
    } else {
      const response = await deviceService.createDevice({
        type: WATCHED_TYPE, name: f.name.trim(), category: f.category, ipAddress: f.ipAddress.trim(),
        macAddress: f.macAddress.trim() || undefined, model: f.model.trim(), location: f.location.trim() || null,
        alertWhenOffline: f.alertWhenOffline, alertDelaySeconds: pickerToDelay(f.alertDelay)
      })
      notifications.showSuccess(`Now watching ${response.data.name}`)
      emit('watched', { watched: [response.data], failed: [] })
      added.value = response.data?.type === WATCHED_TYPE ? response.data : null
    }
    if (!added.value) emit('update:modelValue', false)
  } catch (e) {
    error.value = e.userMessage || e.message || 'Could not save'
  } finally {
    saving.value = false
  }
}

function report({ watched, failed }) {
  if (failed.length) {
    notifications.showWarning(
      `Watching ${watched.length} device${watched.length === 1 ? '' : 's'}; ${failed.length} could not be added (${failed[0].error}).`
    )
  } else {
    notifications.showSuccess(`Now watching ${watched.length} devices`)
  }
}
</script>
