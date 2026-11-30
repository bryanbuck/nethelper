<template>
  <div class="device-live-panel">
    <!-- Delivery + monitoring controls -->
    <v-card class="mb-4">
      <v-card-text class="d-flex flex-wrap align-center ga-4">
        <v-chip :color="connection.color" variant="tonal" size="small">
          <v-icon start :icon="connection.icon" size="small" />
          {{ connection.label }}
        </v-chip>
        <span class="text-body-2 text-medium-emphasis">{{ deliveryNote }}</span>
        <v-spacer />
        <v-tooltip location="bottom" max-width="320">
          <template #activator="{ props: tip }">
            <div v-bind="tip">
              <v-switch
                :model-value="Boolean(device.liveMonitoring)"
                :disabled="!canEdit || toggling || !liveCapable"
                :loading="toggling"
                color="primary"
                density="compact"
                hide-details
                label="Always monitor"
                @update:model-value="toggleMonitoring"
              />
            </div>
          </template>
          Watch this device's ports even when nobody has this tab open, and record
          link and PoE changes as events.
          <template v-if="!canEdit"> Operators and admins can change this.</template>
        </v-tooltip>
      </v-card-text>
      <v-alert
        v-if="!liveCapable"
        type="info"
        variant="tonal"
        density="compact"
        class="mx-4 mb-4"
      >
        {{ unavailableReason }}
      </v-alert>
      <v-alert
        v-else-if="live.state === 'error'"
        type="warning"
        variant="tonal"
        density="compact"
        class="mx-4 mb-4"
      >
        {{ live.error }}
      </v-alert>
      <v-alert
        v-else-if="live.monitor.lastError && !live.monitor.connected"
        type="warning"
        variant="tonal"
        density="compact"
        class="mx-4 mb-4"
      >
        Can't reach the device: {{ live.monitor.lastError }}. Retrying.
      </v-alert>
    </v-card>

    <template v-if="liveCapable && live.state !== 'error'">
      <!-- CPU / memory meters -->
      <v-row v-if="live.metrics && (live.metrics.cpu !== null || live.metrics.memory !== null)" class="mb-1">
        <v-col v-for="meter in meters" :key="meter.label" cols="12" sm="6">
          <v-card>
            <v-card-text>
              <div class="d-flex justify-space-between align-baseline mb-2">
                <span class="text-overline text-medium-emphasis">{{ meter.label }}</span>
                <span class="text-h6">{{ meter.value }}%</span>
              </div>
              <v-progress-linear
                :model-value="meter.value"
                :color="meterColor(meter.value)"
                :bg-color="meterColor(meter.value)"
                bg-opacity="0.2"
                height="8"
                rounded
              />
            </v-card-text>
          </v-card>
        </v-col>
      </v-row>

      <!-- Ports -->
      <v-card class="mb-4">
        <v-card-title class="d-flex flex-wrap align-center column-gap-2">
          <v-icon start icon="mdi-ethernet" />
          Ports
          <v-spacer />
          <span v-if="live.metrics" class="text-caption text-medium-emphasis">
            Counters every {{ Math.round(live.metrics.intervalMs / 1000) }}s
            <template v-if="!live.hasRates"> · collecting rates…</template>
          </span>
        </v-card-title>
        <v-divider />
        <v-table density="compact" class="live-ports">
          <!-- Phones: three columns (port, state, rates) instead of nine -->
          <thead v-if="xs">
            <tr>
              <th>Port</th>
              <th>Link · PoE</th>
              <th class="text-end">In / Out</th>
            </tr>
          </thead>
          <thead v-else>
            <tr>
              <th>Port</th>
              <th>Description</th>
              <th>Mode</th>
              <th>VLAN</th>
              <th>Link</th>
              <th>PoE</th>
              <th class="text-end">In</th>
              <th class="text-end">Out</th>
              <th>Throughput</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="live.state === 'connecting' && !live.ports.length">
              <td :colspan="columnCount" class="text-center text-medium-emphasis py-6">
                <v-progress-circular indeterminate size="20" class="mr-2" />
                Reading port state from the device…
              </td>
            </tr>
            <tr v-else-if="!live.ports.length">
              <td :colspan="columnCount" class="text-center text-medium-emphasis py-6">No ports reported yet.</td>
            </tr>
            <template v-else-if="xs">
              <tr
                v-for="p in live.ports"
                :key="p.port"
                :class="{ 'recently-changed': recentlyChanged(p.port) }"
              >
                <td>
                  <div class="font-weight-medium">{{ p.port }}</div>
                  <div v-if="noteFor(p.port)?.label" class="text-caption" title="Your port label">{{ noteFor(p.port).label }}</div>
                  <div v-if="p.description" class="text-caption text-medium-emphasis">{{ p.description }}</div>
                  <div v-if="p.vlan" class="text-caption text-medium-emphasis">{{ vlanSummary(p.vlan) }}</div>
                </td>
                <td>
                  <div class="d-flex flex-wrap ga-1 py-1">
                    <v-chip :color="linkChip(p).color" size="x-small" variant="tonal">
                      <v-icon start :icon="linkChip(p).icon" size="x-small" />
                      {{ linkChip(p).label }}
                    </v-chip>
                    <v-chip v-if="p.linkUp && stpChip(p.stp)" :color="stpChip(p.stp).color" :title="stpChip(p.stp).title" size="x-small" variant="tonal">
                      <v-icon start :icon="stpChip(p.stp).icon" size="x-small" />
                      {{ stpChip(p.stp).label }}
                    </v-chip>
                    <v-chip v-if="p.poe" :color="poeChip(p).color" size="x-small" variant="tonal">
                      <v-icon start :icon="poeChip(p).icon" size="x-small" />
                      {{ poeChip(p).label }}
                    </v-chip>
                  </div>
                </td>
                <td class="text-end tabular">
                  <div>{{ rate(p.port, 'rxBps') }}</div>
                  <div>{{ rate(p.port, 'txBps') }}</div>
                </td>
              </tr>
            </template>
            <template v-else>
              <tr
                v-for="p in live.ports"
                :key="p.port"
                :class="{ 'recently-changed': recentlyChanged(p.port) }"
              >
                <td class="font-weight-medium">{{ p.port }}</td>
                <td>
                  <div v-if="noteFor(p.port)?.label" title="Your port label">{{ noteFor(p.port).label }}</div>
                  <div class="text-medium-emphasis">{{ p.description || '' }}</div>
                </td>
                <td class="text-no-wrap">
                  <div>{{ vlanModeLabel(p.vlan) }}</div>
                  <div v-if="p.vlan?.lag" class="text-caption text-medium-emphasis">in {{ p.vlan.lag }}</div>
                </td>
                <td class="tabular-wrap">
                  <div v-for="line in vlanLines(p.vlan)" :key="line">{{ line }}</div>
                </td>
                <td>
                  <div class="d-flex flex-wrap ga-1">
                    <v-chip :color="linkChip(p).color" size="x-small" variant="tonal">
                      <v-icon start :icon="linkChip(p).icon" size="x-small" />
                      {{ linkChip(p).label }}
                    </v-chip>
                    <v-chip v-if="p.linkUp && stpChip(p.stp)" :color="stpChip(p.stp).color" :title="stpChip(p.stp).title" size="x-small" variant="tonal">
                      <v-icon start :icon="stpChip(p.stp).icon" size="x-small" />
                      {{ stpChip(p.stp).label }}
                    </v-chip>
                  </div>
                </td>
                <td>
                  <v-chip v-if="p.poe" :color="poeChip(p).color" size="x-small" variant="tonal">
                    <v-icon start :icon="poeChip(p).icon" size="x-small" />
                    {{ poeChip(p).label }}
                  </v-chip>
                </td>
                <td class="text-end tabular">{{ rate(p.port, 'rxBps') }}</td>
                <td class="text-end tabular">{{ rate(p.port, 'txBps') }}</td>
                <td>
                  <LiveSparkline
                    v-if="p.linkUp"
                    :points="live.history[p.port] || []"
                    :format="formatBps"
                    :label="`Port ${p.port} throughput`"
                  />
                </td>
              </tr>
            </template>
          </tbody>
        </v-table>
      </v-card>

      <DeviceEventsCard :events="live.events" empty-text="No events yet. Link and PoE changes show up here as they happen." />
    </template>

    <!-- No live state: what the cloud reports is still recorded -->
    <DeviceEventsCard v-if="!liveCapable" :events="live.events" :empty-text="cloudEventsNote" />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDisplay } from 'vuetify'
import { useLiveStore } from '@/stores/live'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import deviceService from '@/services/device.service'
import { PlatformInfo, liveStateMode, cloudProviderLabel } from '@/models/vendors'
import LiveSparkline from '@/components/devices/LiveSparkline.vue'
import DeviceEventsCard from '@/components/devices/DeviceEventsCard.vue'
import { speedLabel } from '@/models/device-events'
import { usePortLabels } from '@/composables/usePortLabels'
import { vlanLines, vlanModeLabel, vlanSummary } from '@/models/live-vlan'
import { stpChip } from '@/models/port-clients'

const props = defineProps({
  device: { type: Object, required: true },
})
const emit = defineEmits(['update'])
// Port Identity: the user's port labels next to the switch's descriptions.
const { noteFor } = usePortLabels(() => props.device)

const live = useLiveStore()
const authStore = useAuthStore()
const notifications = useNotificationsStore()
// Holds the shared socket open while the Live tab is visible.
useWebSocket()
// Phones get the compact three-column ports table.
const { xs } = useDisplay()
const columnCount = computed(() => (xs.value ? 3 : 9))

const toggling = ref(false)
const now = ref(Date.now())
let clock = null

const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))
const platformLabel = computed(() => PlatformInfo[props.device.platform]?.label || 'these')
const mode = computed(() => liveStateMode(props.device.platform))
const liveCapable = computed(() => Boolean(mode.value) && Boolean(props.device.ipAddress))

// Why live state is off for this device: missing data the user can fix
// comes before "this platform isn't supported".
const unavailableReason = computed(() => {
  if (!props.device.platform) {
    return 'This device has no platform set. Edit it and choose its platform (live state supports AOS-CX switches today).'
  }
  if (!mode.value) {
    return `Live state isn't available for ${platformLabel.value} devices yet. AOS-CX switches are supported today.`
  }
  return 'This device has no IP address. Edit it and add one: live state reads the switch directly.'
})

// Under a cloud, the device's history still comes from what the cloud reports.
const cloudEventsNote = computed(() => {
  const provider = props.device.cloudIntegration?.provider
  if (props.device.managementMode !== 'cloud' || !provider) return 'No events yet.'
  const name = cloudProviderLabel(provider)
  return provider === 'juniper_mist'
    ? `No events yet. Status changes ${name} reports, and port link changes and restarts from its event stream, show up here.`
    : `No events yet. Status changes ${name} reports show up here (checked every few minutes).`
})

const deliveryNote = computed(() => {
  if (mode.value === 'push') return 'The switch pushes link, PoE, VLAN and description changes as they happen (about a second).'
  if (mode.value === 'poll') return 'Link and PoE state is re-read every minute.'
  return ''
})

const connection = computed(() => {
  if (!liveCapable.value) return { label: 'Unavailable', color: 'grey', icon: 'mdi-minus-circle-outline' }
  if (live.state === 'connecting') return { label: 'Connecting', color: 'info', icon: 'mdi-progress-clock' }
  if (live.state === 'error') return { label: 'Unavailable', color: 'warning', icon: 'mdi-alert-outline' }
  if (live.monitor.connected) return { label: 'Live', color: 'success', icon: 'mdi-access-point' }
  return { label: 'Reconnecting', color: 'warning', icon: 'mdi-lan-pending' }
})

const meters = computed(() => [
  { label: 'CPU', value: live.metrics?.cpu },
  { label: 'Memory', value: live.metrics?.memory },
].filter((m) => typeof m.value === 'number'))

function meterColor(value) {
  if (value >= 90) return 'error'
  if (value >= 75) return 'warning'
  return 'primary'
}

function linkChip(p) {
  if (p.adminUp === false) return { label: 'Disabled', color: 'grey', icon: 'mdi-cancel' }
  if (p.linkUp) return { label: p.speedMbps ? speedLabel(p.speedMbps) : 'Up', color: 'success', icon: 'mdi-arrow-up-bold' }
  return { label: 'Down', color: 'grey', icon: 'mdi-arrow-down-bold' }
}

function poeChip(p) {
  const status = p.poe?.status
  const watts = live.metrics?.ports?.[p.port]?.poeW ?? p.poe?.powerW
  if (status === 'delivering') {
    return { label: watts ? `${watts.toFixed(1)} W` : 'Delivering', color: 'success', icon: 'mdi-flash' }
  }
  if (status && /fault|denied|error|overload|short/i.test(status)) {
    return { label: 'Fault', color: 'error', icon: 'mdi-flash-alert' }
  }
  if (status === 'searching') return { label: 'Searching', color: 'grey', icon: 'mdi-flash-outline' }
  return { label: 'Off', color: 'grey', icon: 'mdi-flash-off' }
}

function formatBps(bps) {
  if (bps == null) return '—'
  const units = ['b/s', 'kb/s', 'Mb/s', 'Gb/s']
  let value = bps
  let i = 0
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000
    i += 1
  }
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`
}

function rate(port, key) {
  if (!live.hasRates) return '—'
  return formatBps(live.metrics?.ports?.[port]?.[key])
}

function recentlyChanged(port) {
  const at = live.changedAt[port]
  return at && now.value - at < 3000
}

async function toggleMonitoring(enabled) {
  toggling.value = true
  try {
    const response = await deviceService.setLiveMonitoring(props.device.id, enabled)
    // The parent owns the device object (it may not be the store's copy).
    emit('update', { liveMonitoring: response?.data?.liveMonitoring ?? enabled })
    notifications.showSuccess(enabled
      ? `Always monitoring ${props.device.name}`
      : `Stopped always-on monitoring of ${props.device.name}`)
  } catch (err) {
    notifications.showError(err.userMessage || err.message || 'Could not change live monitoring')
  } finally {
    toggling.value = false
  }
}

function start() {
  if (liveCapable.value) live.watch(props.device.id)
  else live.watchEvents(props.device.id)
}

watch(() => props.device.id, () => start())
// Platform or IP fixed while the tab is open: start (or stop) without a reload.
watch(liveCapable, () => start())

onMounted(() => {
  start()
  clock = setInterval(() => { now.value = Date.now() }, 1000)
})

onUnmounted(() => {
  clearInterval(clock)
  live.unwatch()
})
</script>

<style scoped>
.tabular {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* A long allowed list wraps inside a bounded cell instead of widening the table. */
.tabular-wrap {
  font-variant-numeric: tabular-nums;
  min-width: 9rem;
  max-width: 18rem;
}

.live-ports tr.recently-changed td {
  background: rgba(var(--v-theme-primary), 0.08);
  transition: background 0.3s;
}

.live-ports td {
  transition: background 1.5s;
}
</style>
