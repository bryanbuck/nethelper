<template>
  <!-- Overview of a watched device (ping only): what it is, how available it
       has been, and where Port Identity last saw it. Loads its own context
       (GET /devices/:id), like the page's other context cards. -->
  <div>
    <v-row>
      <v-col cols="6" md="3">
        <v-card>
          <v-card-text>
            <div class="text-overline text-medium-emphasis">Category</div>
            <div class="text-h6 stat-value">{{ category.label }}</div>
            <v-icon class="mt-1" :icon="category.icon" />
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="6" md="3">
        <v-card>
          <v-card-text>
            <div class="text-overline text-medium-emphasis">IP Address</div>
            <div class="text-h6 stat-value">{{ device.ipAddress || 'N/A' }}</div>
            <div class="text-caption text-medium-emphasis mt-1">{{ device.macAddress || 'MAC not known' }}</div>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="6" md="3">
        <v-card>
          <v-card-text>
            <div class="text-overline text-medium-emphasis">Location</div>
            <div class="text-h6 stat-value">{{ device.location || 'N/A' }}</div>
            <v-icon size="small" class="text-medium-emphasis mt-1">mdi-map-marker</v-icon>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="6" md="3">
        <v-card>
          <v-card-text>
            <div class="text-overline text-medium-emphasis">Last Ping Reply</div>
            <div class="text-h6 stat-value">{{ lastReply ? timeAgo(lastReply) : 'Never' }}</div>
            <div class="text-caption text-medium-emphasis mt-1">
              <template v-if="device.pingStatus === 'online' && device.pingResponseTime != null">{{ device.pingResponseTime }} ms</template>
              <template v-else-if="!device.pingStatus">Not checked yet</template>
              <template v-else>{{ device.pingStatus }}</template>
            </div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <v-row class="mt-4">
      <v-col cols="12" md="6">
        <v-card class="h-100">
          <v-card-title class="d-flex flex-wrap align-center ga-2">
            <v-icon>mdi-chart-timeline-variant</v-icon>
            Availability
            <v-spacer />
            <v-btn variant="text" size="small" :to="{ query: { tab: 'history' } }">History</v-btn>
          </v-card-title>
          <v-card-text>
            <v-alert v-if="loadError" type="warning" variant="tonal" density="compact" class="mb-2">
              Couldn't load availability: {{ loadError }}
              <template #append>
                <v-btn variant="text" size="small" @click="load">Retry</v-btn>
              </template>
            </v-alert>
            <v-table density="compact" class="table-stack">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>{{ upLabel }}</th>
                  <th>Outages</th>
                  <th>Time offline</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="w in windows" :key="w.key">
                  <td>{{ w.label }}</td>
                  <td :data-label="upLabel" :class="`text-${w.info.color} font-weight-medium`">{{ w.info.text }}</td>
                  <td data-label="Outages">{{ w.data?.knownMs ? w.data.outages : '—' }}</td>
                  <td data-label="Time offline">{{ w.data?.downMs ? durationLabel(w.data.downMs) : '—' }}</td>
                </tr>
              </tbody>
            </v-table>
            <p v-if="device.checkStatus" class="text-caption text-medium-emphasis mt-2 mb-0">
              This device's status comes from a check (marked "Decides status" under Checks): while it decides,
              availability follows it, and ping is only context. Time with no data is left out, never counted as up.
            </p>
            <p v-else class="text-caption text-medium-emphasis mt-2 mb-0">
              From NetHelper's ping checks. Time with no ping data is left out, never counted as up.
            </p>
          </v-card-text>
        </v-card>
      </v-col>

      <v-col cols="12" md="6">
        <v-card class="h-100">
          <v-card-title class="d-flex align-center ga-2">
            <v-icon>mdi-ethernet</v-icon>
            Connected To
          </v-card-title>
          <v-card-text v-if="connectedTo">
            <div class="text-body-1">
              <router-link :to="portLink" class="text-primary text-decoration-none font-weight-medium">
                {{ connectedTo.deviceName }} · port {{ connectedTo.portLabel || connectedTo.port }}
              </router-link>
              <v-chip size="x-small" variant="tonal" class="ml-2" :color="connectedTo.state === 'gone' ? 'grey' : 'success'">
                {{ connectedTo.state === 'gone' ? 'not there now' : connectedTo.state === 'unconfirmed' ? 'unconfirmed' : 'here' }}
              </v-chip>
            </div>
            <div v-if="move" class="text-body-2 text-medium-emphasis mt-1">
              <v-icon size="small" class="mr-1">mdi-swap-horizontal</v-icon>
              Moved here from {{ move.from }}<template v-if="move.vlan != null"> (VLAN {{ move.vlan }})</template>,
              <router-link :to="activityLink" class="text-primary">{{ timeAgo(move.at) }}</router-link>
            </div>
            <v-alert v-if="addressUnknown" type="warning" variant="tonal" density="compact" class="mt-2" :title="addressUnknown.title">
              {{ addressUnknown.text }}
            </v-alert>
            <v-list density="compact" class="wrap-lines pa-0 mt-2">
              <v-list-item v-if="connectedTo.noteLabel" class="px-0" title="Port label" :subtitle="connectedTo.noteLabel" />
              <v-list-item v-if="connectedTo.description" class="px-0" title="Port description" :subtitle="connectedTo.description" />
              <v-list-item v-if="connectedTo.vlan != null" class="px-0" title="VLAN" :subtitle="String(connectedTo.vlan)" />
              <v-list-item v-if="poe" class="px-0" title="PoE" :subtitle="poe.label" />
              <v-list-item
                class="px-0"
                :title="connectedTo.state === 'gone' ? 'Left' : 'Last seen on the port'"
                :subtitle="timeAgo(connectedTo.state === 'gone' ? connectedTo.goneAt || connectedTo.lastSeen : connectedTo.lastSeen)"
              />
              <v-list-item v-if="connectedTo.hostname" class="px-0" title="Hostname seen" :subtitle="connectedTo.hostname" />
              <v-list-item v-if="announced" class="px-0" title="Announces itself as (LLDP/CDP)">
                <v-list-item-subtitle>{{ announced.name }}</v-list-item-subtitle>
                <v-list-item-subtitle v-if="announced.detail">{{ announced.detail }}</v-list-item-subtitle>
              </v-list-item>
            </v-list>
          </v-card-text>
          <v-card-text v-else class="text-body-2 text-medium-emphasis">
            <template v-if="!device.macAddress">
              Add this device's MAC address to see the switch port it is plugged into.
            </template>
            <template v-else>
              No switch NetHelper reads has seen this MAC on a port. It may be on Wi-Fi, behind an unmanaged switch,
              or on a switch without a linked credential.
            </template>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <v-row class="mt-4">
      <v-col cols="12" md="6">
        <v-card class="h-100">
          <v-card-title class="d-flex align-center ga-2">
            <v-icon>mdi-bell-outline</v-icon>
            Alerting
          </v-card-title>
          <v-card-text>
            <v-switch
              :model-value="device.alertWhenOffline === true"
              color="primary"
              label="Alert when offline"
              hide-details
              :disabled="!canEdit || savingAlert"
              :loading="savingAlert"
              @update:model-value="setAlert"
            />
            <div class="text-caption text-medium-emphasis">
              {{ device.alertWhenOffline
                ? 'An alert opens when this device stays offline (rule "Watched device offline").'
                : 'Outages are recorded in the History tab only.' }}
            </div>
            <v-select
              v-if="device.alertWhenOffline"
              :model-value="delayToPicker(device.alertDelaySeconds)"
              :items="ALERT_DELAY_OPTIONS"
              item-title="title"
              item-value="value"
              label="Alert"
              variant="outlined"
              density="compact"
              class="mt-4 delay-select"
              :hint="alertDelayInfo(device.alertDelaySeconds).subtitle"
              persistent-hint
              :disabled="!canEdit || savingAlert"
              @update:model-value="setDelay"
            >
              <template #item="{ props: itemProps, item }">
                <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" />
              </template>
            </v-select>
            <!-- A pin on the switch port (the port note's expected device): the
                 port.expected-client rule then reports it moved or missing -->
            <template v-if="pin">
              <v-switch
                :model-value="pin.pinned"
                color="primary"
                label="Alert when it leaves its port"
                hide-details
                class="mt-4"
                :disabled="!canEdit || savingPin || pin.otherMac"
                :loading="savingPin"
                @update:model-value="setPin"
              />
              <div class="text-caption text-medium-emphasis">
                <template v-if="pin.otherMac">
                  Port {{ pin.portName }} on {{ pin.switchName }} expects another device ({{ pin.otherMac }}).
                  Change that on the switch's <router-link :to="portLink" class="text-primary">Ports tab</router-link>.
                </template>
                <template v-else-if="pin.pinned">
                  Pinned to {{ pin.switchName }} port {{ pin.portName }}: an alert opens when a read finds it missing there
                  (rule "Expected device missing from its port").
                </template>
                <template v-else>
                  Pins it to {{ pin.switchName }} port {{ pin.portName }} (a port note anyone can see on the Ports tab).
                </template>
              </div>
            </template>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" md="6">
        <v-card class="h-100">
          <v-card-title class="d-flex align-center ga-2">
            <v-icon>mdi-information-outline</v-icon>
            Details
          </v-card-title>
          <v-card-text>
            <v-list density="compact" class="wrap-lines pa-0">
              <v-list-item class="px-0" title="Model" :subtitle="device.model || 'Not set'" />
              <v-list-item v-if="meta.macVendor" class="px-0" title="MAC vendor" :subtitle="meta.macVendor" />
              <v-list-item v-if="meta.hostname" class="px-0" title="Hostname (discovery)" :subtitle="meta.hostname" />
              <v-list-item v-if="meta.openPorts?.length" class="px-0" title="Open ports (discovery scan)" :subtitle="meta.openPorts.join(', ')" />
              <v-list-item v-if="device.deviceGroups?.length" class="px-0" title="Groups" :subtitle="device.deviceGroups.map((g) => g.name).join(', ')" />
              <v-list-item class="px-0" title="Watched since" :subtitle="device.createdAt ? new Date(device.createdAt).toLocaleDateString() : '—'" />
            </v-list>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- Availability per calendar month, kept longer than the ping events above -->
    <DeviceMonthlyAvailabilityCard :device-id="device.id" />
    <!-- Service checks: more than ping (its web page, DNS, certificate...) -->
    <DeviceChecksCard :device-id="device.id" :can-edit="canEdit" />
  </div>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import deviceService from '@/services/device.service'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import { timeAgo, durationLabel, DEFAULT_ACTIVITY_CATEGORIES } from '@/models/activity'
import { categoryInfo, uptimeInfo, announcedAs, moveInfo, addressUnknownInfo, ALERT_DELAY_OPTIONS, delayToPicker, pickerToDelay, alertDelayInfo } from '@/models/watched-devices'
import { poeChip } from '@/models/port-clients'
import portsService from '@/services/ports.service'
import DeviceMonthlyAvailabilityCard from '@/components/devices/DeviceMonthlyAvailabilityCard.vue'
import DeviceChecksCard from '@/components/checks/DeviceChecksCard.vue'

const props = defineProps({
  device: { type: Object, required: true },
  canEdit: { type: Boolean, default: false }
})
const emit = defineEmits(['patch'])
const notifications = useNotificationsStore()

// connectedTo, lastMove and availability come with GET /devices/:id, not with a list row
const context = ref({ connectedTo: null, lastMove: null, availability: null })
// A failed load must not read as "no ping history": say so, with a retry
const loadError = ref(null)
let seq = 0
async function load() {
  const mine = ++seq
  try {
    const response = await deviceService.getDevice(props.device.id)
    if (mine !== seq) return
    const row = response.data || {}
    context.value = { connectedTo: row.connectedTo || null, lastMove: row.lastMove || null, availability: row.availability || null }
    loadError.value = null
    // The address may have followed the MAC since the page's row was loaded
    if (row.ipAddress && row.ipAddress !== props.device.ipAddress) emit('patch', { ipAddress: row.ipAddress })
  } catch (error) {
    if (mine === seq) loadError.value = error?.message || 'the request failed'
  }
}
watch(() => props.device.id, load, { immediate: true })

const { on, off } = useWebSocket()
const onEvent = (e) => {
  if (e?.deviceId === props.device.id && (e.type?.startsWith('ping.') || e.type === 'address.changed' || e.type === 'connection.moved')) load()
}
const onPorts = (e) => {
  if (!e?.deviceId || e.deviceId === context.value.connectedTo?.deviceId || !context.value.connectedTo) load()
}
on('device:event', onEvent)
on('ports:updated', onPorts)
onUnmounted(() => {
  off('device:event', onEvent)
  off('ports:updated', onPorts)
})

const category = computed(() => categoryInfo(props.device.category))
const meta = computed(() => props.device.metadata || {})
const lastReply = computed(() => props.device.pingLastSeen || null)
// A deciding service check (Device.checkStatus) replaces ping as the status source.
const upLabel = computed(() => (props.device.checkStatus ? 'Up' : 'Answered ping'))
const connectedTo = computed(() => context.value.connectedTo)
const poe = computed(() => poeChip(connectedTo.value?.poe))
const announced = computed(() => announcedAs(connectedTo.value?.lldp))
const move = computed(() => moveInfo(context.value.lastMove, connectedTo.value))
const addressUnknown = computed(() => addressUnknownInfo(props.device, connectedTo.value))
// The move's entry in the feed: watched devices' events are off by default there
const activityLink = computed(() => ({
  path: '/activity',
  query: { deviceId: props.device.id, categories: [...DEFAULT_ACTIVITY_CATEGORIES, 'watched'].join(',') }
}))
const portLink = computed(() => ({
  path: `/devices/${connectedTo.value.deviceId}`,
  query: { tab: 'ports', port: connectedTo.value.portLabel || connectedTo.value.port }
}))
const windows = computed(() => [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']].map(([key, label]) => {
  const data = context.value.availability?.[key] || null
  return { key, label, data, info: uptimeInfo(data) }
}))

// Pinning needs a port it is on now; a port expecting another MAC is left to the Ports tab
const pin = computed(() => {
  const c = connectedTo.value
  if (!c || c.state === 'gone') return null
  return {
    pinned: c.pinned === true,
    otherMac: c.expectedMac && !c.pinned ? c.expectedMac : null,
    switchName: c.deviceName,
    portName: c.portLabel || c.port
  }
})
const savingPin = ref(false)
async function setPin(enabled) {
  const c = connectedTo.value
  if (!c) return
  savingPin.value = true
  try {
    await portsService.setNote(c.deviceId, c.port, {
      expectedMac: enabled ? props.device.macAddress : '',
      portLabel: c.portLabel || c.port
    })
    context.value = { ...context.value, connectedTo: { ...c, pinned: enabled, expectedMac: enabled ? props.device.macAddress : null } }
    notifications.showSuccess(enabled ? `Pinned to ${c.deviceName} port ${c.portLabel || c.port}` : 'Pin removed')
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change the pin')
  } finally {
    savingPin.value = false
  }
}

const savingAlert = ref(false)
async function setDelay(value) {
  const seconds = pickerToDelay(value)
  savingAlert.value = true
  try {
    await deviceService.setOfflineAlerts([props.device.id], undefined, seconds)
    emit('patch', { alertDelaySeconds: seconds })
    notifications.showSuccess(`Alert delay: ${alertDelayInfo(seconds).title.toLowerCase()}`)
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change the alert delay')
  } finally {
    savingAlert.value = false
  }
}
async function setAlert(enabled) {
  savingAlert.value = true
  try {
    await deviceService.setOfflineAlerts([props.device.id], enabled)
    emit('patch', { alertWhenOffline: enabled })
    notifications.showSuccess(`Offline alerts ${enabled ? 'on' : 'off'}`)
  } catch (e) {
    notifications.showError(e.userMessage || 'Could not change offline alerts')
  } finally {
    savingAlert.value = false
  }
}
</script>

<style scoped>
.delay-select { max-width: 320px; }
@media (max-width: 599.98px) { .delay-select { max-width: none; } }
</style>
