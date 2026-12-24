<template>
  <!-- One Activity item or alert: what it means, what to check, next steps, and what
       NetHelper already knows around it. Beside the list on a wide screen, over it otherwise.
       Stepping to another item changes the URL (?item=), which must not close it: no route watcher. -->
  <v-navigation-drawer
    :model-value="!!itemId"
    location="right"
    :width="xs ? viewportWidth : 440"
    :temporary="over"
    :permanent="!over && !!itemId"
    :scrim="xs"
    disable-route-watcher
    class="event-detail"
    role="complementary"
    aria-label="Event details"
    @update:model-value="(open) => { if (!open) emit('close') }"
    @keydown.esc="emit('close')"
  >
    <div class="d-flex align-center ga-1 px-2 py-1 event-detail-bar">
      <v-btn icon="mdi-chevron-up" variant="text" size="small" title="Newer" aria-label="Newer" :disabled="!newerId" @click="emit('step', newerId)" />
      <v-btn icon="mdi-chevron-down" variant="text" size="small" title="Older" aria-label="Older" :disabled="!olderId" @click="emit('step', olderId)" />
      <v-spacer />
      <v-btn icon="mdi-link-variant" variant="text" size="small" title="Copy link" aria-label="Copy link" @click="copyLink" />
      <v-btn ref="closeButton" icon="mdi-close" variant="text" size="small" title="Close" aria-label="Close" @click="emit('close')" />
    </div>
    <v-divider />
    <v-progress-linear v-if="loading" indeterminate color="primary" />

    <v-alert v-if="error" type="warning" variant="tonal" density="compact" class="ma-4">{{ error }}</v-alert>

    <div v-if="detail" class="px-4 py-3">
      <!-- What happened -->
      <div class="d-flex ga-3">
        <v-avatar :color="info.color" variant="tonal" size="36"><v-icon :icon="info.icon" /></v-avatar>
        <div class="event-detail-text">
          <h2 class="text-subtitle-1 font-weight-medium event-detail-title">{{ info.label }}</h2>
          <div class="d-flex flex-wrap align-center ga-2">
            <router-link v-if="detail.device" :to="`/devices/${detail.device.id}`" class="event-link">{{ detail.device.name }}</router-link>
            <span v-else-if="detail.item.device" class="text-medium-emphasis" title="Device no longer exists">{{ detail.item.device.name }}</span>
            <span v-else-if="detail.item.siteName" class="text-medium-emphasis">Site {{ detail.item.siteName }}</span>
            <v-chip v-if="status" size="x-small" variant="tonal" :color="status.color" :prepend-icon="status.icon">{{ status.text }}</v-chip>
          </div>
          <div class="text-caption text-medium-emphasis">{{ new Date(detail.item.at).toLocaleString() }} · {{ timeAgo(detail.item.at) }}</div>
        </div>
      </div>
      <p v-for="line in messages" :key="line" class="text-body-2 mt-2 mb-0 event-detail-message">{{ line }}</p>
      <dl v-if="facts.length" class="event-facts mt-2">
        <template v-for="fact in facts" :key="fact.label">
          <dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd>
        </template>
      </dl>

      <div v-if="current" class="d-flex align-start ga-2 mt-3">
        <v-chip size="small" variant="tonal" :color="current.color" :prepend-icon="current.icon">{{ current.chip }}</v-chip>
        <span class="text-body-2 event-detail-text">{{ current.text }}</span>
      </div>
      <div v-if="repeats" class="text-body-2 text-medium-emphasis mt-1">
        <v-icon icon="mdi-repeat" size="x-small" class="mr-1" />{{ repeats }}
      </div>

      <div v-if="ack" class="d-flex flex-wrap ga-2 mt-3">
        <v-btn size="small" variant="tonal" color="warning" prepend-icon="mdi-check" :loading="acting === 'acknowledge'" @click="acknowledge">Acknowledge</v-btn>
        <v-btn v-if="ack.kind === 'alert'" size="small" variant="text" prepend-icon="mdi-check-all" :loading="acting === 'resolve'" @click="resolve">Resolve now</v-btn>
      </div>

      <!-- What it means and what to do -->
      <section class="event-section">
        <h3>What it means</h3>
        <p class="text-body-2 mb-0">{{ detail.guide.meaning }}</p>
      </section>
      <section v-if="detail.guide.checks?.length" class="event-section">
        <h3>What to check</h3>
        <ol class="text-body-2 event-checks">
          <li v-for="check in detail.guide.checks" :key="check">{{ check }}</li>
        </ol>
        <div v-if="detail.guide.match === 'family'" class="text-caption text-medium-emphasis mt-1">General advice for this kind of alarm.</div>
      </section>
      <section v-if="steps.length || lookupId || detail.guide.doc" class="event-section">
        <h3>Next steps</h3>
        <div class="d-flex flex-wrap ga-2">
          <template v-for="step in steps" :key="step.id">
            <v-btn v-if="step.to" size="small" variant="outlined" color="primary" :prepend-icon="step.icon" :to="step.to">{{ step.label }}</v-btn>
            <v-btn v-else size="small" variant="outlined" color="primary" :prepend-icon="step.icon" @click="compare">{{ step.label }}</v-btn>
          </template>
        </div>
        <DeviceAddressLookup v-if="lookupId" :device-id="lookupId" />
        <a v-if="detail.guide.doc" :href="detail.guide.doc.url" target="_blank" rel="noopener noreferrer" class="event-link text-body-2 d-inline-block mt-2">
          {{ detail.guide.doc.label }}<v-icon icon="mdi-open-in-new" size="x-small" class="ml-1" />
        </a>
      </section>

      <!-- What NetHelper knows -->
      <section v-for="port in blocks.port || []" :key="port.port" class="event-section">
        <h3>Port {{ port.label }}</h3>
        <EventPortFacts :facts="port" />
      </section>

      <section v-if="blocks.connection" class="event-section">
        <h3>Where it is connected</h3>
        <div v-for="link in blocks.connection.links" :key="`${link.switchName}-${link.port}`" class="mb-2">
          <div class="text-body-2">
            <router-link v-if="link.device" :to="{ path: `/devices/${link.device.id}`, query: { tab: 'ports', port: link.port } }" class="event-link">{{ link.switchName }}</router-link>
            <span v-else class="font-weight-medium">{{ link.switchName || 'An unknown switch' }}</span>
            port {{ link.port }}
            <span v-if="link.device" class="text-medium-emphasis"> · {{ link.switchName }} is {{ statusLabel(link.device.status) }} now</span>
          </div>
          <div class="text-caption text-medium-emphasis">{{ linkSourceText(link) }}</div>
          <EventPortFacts v-if="link.facts" :facts="link.facts" :clients="false" />
        </div>
        <div v-if="blocks.connection.total > blocks.connection.links.length" class="text-caption text-medium-emphasis">
          and {{ blocks.connection.total - blocks.connection.links.length }} more; see the map
        </div>
      </section>

      <section v-if="blocks.elsewhere" class="event-section">
        <h3>Other devices at that moment</h3>
        <div v-if="!blocks.elsewhere.total" class="text-body-2 text-medium-emphasis">
          No other device went offline or restarted within {{ blocks.elsewhere.minutes }} minutes of it.
        </div>
        <template v-else>
          <div class="text-body-2 mb-1">
            {{ otherDevices(blocks.elsewhere.total) }} went offline or restarted within {{ blocks.elsewhere.minutes }} minutes of it. They may or may not be related.
          </div>
          <div v-for="other in blocks.elsewhere.devices" :key="other.id" class="text-body-2">
            <router-link :to="`/devices/${other.id}`" class="event-link">{{ other.name }}</router-link>
            <span class="text-medium-emphasis ml-1">{{ elsewhereText(other) }} at {{ clock(other.at) }} · {{ statusLabel(other.status) }} now</span>
          </div>
          <div v-if="blocks.elsewhere.total > blocks.elsewhere.devices.length" class="text-caption text-medium-emphasis">
            and {{ blocks.elsewhere.total - blocks.elsewhere.devices.length }} more
          </div>
        </template>
      </section>

      <section v-if="blocks.checks" class="event-section">
        <h3>Service checks</h3>
        <div v-for="check in blocks.checks" :key="check.id" class="text-body-2">
          <v-icon :icon="checkStatusInfo(check.status).icon" :color="checkStatusInfo(check.status).color" size="x-small" class="mr-1" />
          <span :class="check.isSubject && 'font-weight-medium'">{{ check.name }}</span>
          <span class="text-medium-emphasis ml-1">{{ checkLine(check) }}</span>
        </div>
      </section>

      <section v-if="blocks.config" class="event-section">
        <h3>Configuration</h3>
        <div class="text-body-2">{{ configLine(blocks.config, detail.item.at) }}</div>
      </section>
      <section v-if="blocks.backup" class="event-section">
        <h3>Config backups</h3>
        <div class="text-body-2">{{ backupLine(blocks.backup) }}</div>
        <div v-if="blocks.backup.failed?.error" class="text-caption text-medium-emphasis event-detail-message">{{ blocks.backup.failed.error }}</div>
      </section>
      <section v-if="blocks.integration" class="event-section">
        <h3>{{ blocks.integration.name }}</h3>
        <div class="text-body-2">{{ integrationLine(blocks.integration) }}</div>
      </section>

      <section v-if="detail.openAlerts.length" class="event-section">
        <h3>{{ detail.alert ? 'Other open alerts' : 'Open alerts' }} on this device</h3>
        <button v-for="alert in detail.openAlerts" :key="alert.id" type="button" class="event-row text-body-2" @click="emit('open', alertItemId(alert.id))">
          <v-icon :icon="severityMeta(alert.severity).icon" :color="severityMeta(alert.severity).color" size="x-small" class="mr-1" />
          {{ alert.title }}<span class="text-medium-emphasis"> · since {{ timeAgo(alert.firstSeenAt) }}</span>
        </button>
      </section>

      <section v-if="detail.nearby?.items.length" class="event-section">
        <h3>Around that time on this device</h3>
        <button v-for="near in nearby" :key="near.id" type="button" class="event-row text-body-2" @click="emit('open', near.id)">
          <v-icon :icon="near.info.icon" :color="near.info.color" size="x-small" class="mr-1" />
          <span class="text-medium-emphasis">{{ clock(near.at) }}</span> {{ near.info.label }}
        </button>
        <div v-if="detail.nearby.total > detail.nearby.items.length" class="text-caption text-medium-emphasis">
          and {{ detail.nearby.total - detail.nearby.items.length }} more within {{ detail.nearby.minutes }} minutes
        </div>
      </section>
    </div>

    <BackupCompareDialog ref="compareDialog" @error="notifications.showError($event)" />
  </v-navigation-drawer>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDisplay } from 'vuetify'
import BackupCompareDialog from '@/components/backups/BackupCompareDialog.vue'
import DeviceAddressLookup from '@/components/devices/DeviceAddressLookup.vue'
import EventPortFacts from '@/components/activity/EventPortFacts.vue'
import activityService from '@/services/activity.service'
import { useOfflineAck } from '@/composables/useOfflineAck'
import { useWebSocket } from '@/composables/useWebSocket'
import { useAlertsStore } from '@/stores/alerts'
import { useAuthStore } from '@/stores/auth'
import { useBackupsStore } from '@/stores/backups'
import { useNotificationsStore } from '@/stores/notifications'
import { activityInfo, timeAgo } from '@/models/activity'
import { severityMeta } from '@/models/alerts'
import { checkStatusInfo } from '@/models/checks'
import { DeviceStatusInfo } from '@/models/Device'
import {
  ackTarget, alertItemId, backupLine, checkLine, configLine, currentLine, deviceStatus, elsewhereText, integrationLine, linkSourceText,
  messageLines, nextSteps, otherDevices, recordedFacts, repeatsLine
} from '@/models/event-detail'

const props = defineProps({
  // The feed id shown, or null when closed
  itemId: { type: String, default: null },
  // The ids of the list it was opened from, newest first, to step through
  ids: { type: Array, default: () => [] },
  // The window width from which it sits beside the page instead of over it (0: always over)
  besideFrom: { type: Number, default: 1280 }
})
const emit = defineEmits(['open', 'step', 'close', 'changed'])

// Live changes come in bursts (a flap, a sync): one reload once they settle.
const RELOAD_DELAY_MS = 1500

const { xs, width: viewportWidth } = useDisplay()
const over = computed(() => !props.besideFrom || viewportWidth.value < props.besideFrom)
const authStore = useAuthStore()
const alertsStore = useAlertsStore()
const backupsStore = useBackupsStore()
const notifications = useNotificationsStore()
const { setAcknowledged } = useOfflineAck()

const detail = ref(null)
const loading = ref(false)
const error = ref(null)
const acting = ref(null)
const compareDialog = ref(null)
const closeButton = ref(null)

const info = computed(() => activityInfo(detail.value.item))
const status = computed(() => deviceStatus(detail.value?.device))
const messages = computed(() => messageLines(detail.value))
const facts = computed(() => recordedFacts(detail.value))
const current = computed(() => currentLine(detail.value))
const repeats = computed(() => repeatsLine(detail.value.repeats))
const blocks = computed(() => detail.value.blocks)
const steps = computed(() => nextSteps(detail.value, authStore.userRole).filter((s) => s.id !== 'address-lookup'))
const lookupId = computed(() => (nextSteps(detail.value, authStore.userRole).some((s) => s.id === 'address-lookup') ? detail.value.device.id : null))
const ack = computed(() => ackTarget(detail.value, authStore.userRole))
const nearby = computed(() => detail.value.nearby.items.map((item) => ({ ...item, info: activityInfo(item) })))

const position = computed(() => props.ids.indexOf(props.itemId))
const newerId = computed(() => (position.value > 0 ? props.ids[position.value - 1] : null))
const olderId = computed(() => (position.value >= 0 ? props.ids[position.value + 1] || null : null))

const clock = (value) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const statusLabel = (value) => (DeviceStatusInfo[value] || DeviceStatusInfo.unknown).label.toLowerCase()

let loadSeq = 0
async function load({ quiet = false } = {}) {
  const id = props.itemId
  const seq = ++loadSeq
  if (!id) return
  if (!quiet) loading.value = true
  try {
    const reply = await activityService.get(id)
    if (seq !== loadSeq) return
    detail.value = reply
    error.value = null
  } catch (err) {
    if (seq !== loadSeq) return
    // A failed live reload leaves what is shown.
    if (!quiet) {
      detail.value = null
      error.value = err.statusCode === 404 ? 'This event is no longer stored: old activity is deleted after a while.' : err.userMessage || err.message
    }
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

let opener = null
watch(() => props.itemId, async (id, before) => {
  if (id && !before) opener = document.activeElement
  if (!id) {
    loadSeq++
    loading.value = false
    detail.value = null
    error.value = null
    // Back to the row it was opened from.
    if (opener?.isConnected) opener.focus?.({ preventScroll: true })
    opener = null
    return
  }
  load()
  if (!before) {
    await nextTick()
    closeButton.value?.$el?.focus?.({ preventScroll: true })
  }
}, { immediate: true })

async function act(name, run) {
  acting.value = name
  try {
    await run()
    await load({ quiet: true })
    emit('changed')
  } catch (err) {
    notifications.showError(err.userMessage || err.message || `Failed to ${name}`)
  } finally {
    acting.value = null
  }
}
const acknowledge = () => act('acknowledge', async () => {
  // Acknowledging the device reports its own result.
  if (ack.value.kind === 'device') return setAcknowledged([ack.value.id], true)
  await alertsStore.acknowledge([ack.value.id])
  notifications.showSuccess('Alert acknowledged')
})
const resolve = () => act('resolve', async () => {
  await alertsStore.resolve([ack.value.id])
  notifications.showSuccess('Alert resolved')
})

function compare() {
  const { change, previous } = blocks.value.config
  const deviceId = detail.value.item.deviceId
  compareDialog.value.open({ to: change, from: previous, loadHistory: () => backupsStore.fetchDeviceBackupHistory(deviceId) })
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(window.location.href)
    notifications.showSuccess('Link copied')
  } catch {
    // The clipboard needs HTTPS (or localhost) and permission.
    notifications.showError('The browser did not allow copying; copy the address bar instead')
  }
}

// The panel follows its subject: an outage that ends, an alert someone else acknowledges.
let reloadTimer = null
const reloadSoon = () => {
  if (!props.itemId) return
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => load({ quiet: true }), RELOAD_DELAY_MS)
}
const about = (deviceId) => Boolean(deviceId) && deviceId === detail.value?.item.deviceId
const onDevice = (e) => { if (about(e?.deviceId)) reloadSoon() }
const onAlert = ({ alert, alerts = [] } = {}) => {
  if ([alert, ...alerts].some((a) => a && (about(a.deviceId) || a.id === detail.value?.alert?.id))) reloadSoon()
}
const onAlarms = () => { if (detail.value?.item.kind === 'cloud-alarm') reloadSoon() }
const { on, off } = useWebSocket()
onMounted(() => {
  on('device:event', onDevice)
  on('alert:new', onAlert)
  on('alert:updated', onAlert)
  on('cloud:alarms', onAlarms)
})
onUnmounted(() => {
  clearTimeout(reloadTimer)
  off('device:event', onDevice)
  off('alert:new', onAlert)
  off('alert:updated', onAlert)
  off('cloud:alarms', onAlarms)
})
</script>

<style scoped>
.event-detail-bar {
  position: sticky;
  top: 0;
  z-index: 1;
  background: rgb(var(--v-theme-surface));
}

.event-detail-text {
  min-width: 0;
  flex: 1 1 0;
}

.event-detail-title {
  line-height: 1.3;
}

.event-detail-message {
  overflow-wrap: anywhere;
}

.event-facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 2px 12px;
  font-size: 0.8125rem;
}

.event-facts dt {
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

.event-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.event-section {
  margin-top: 16px;
}

.event-section h3 {
  font-size: 0.875rem;
  font-weight: 600;
  margin-bottom: 4px;
}

.event-checks {
  padding-left: 20px;
  margin: 0;
}

.event-checks li + li {
  margin-top: 4px;
}

.event-link {
  color: rgb(var(--v-theme-primary-text));
  font-weight: 500;
  text-decoration: none;
}

.event-link:hover {
  text-decoration: underline;
}

.event-row {
  display: block;
  width: 100%;
  padding: 4px 0;
  text-align: left;
  color: inherit;
  background: none;
  border: 0;
  cursor: pointer;
}

.event-row:hover,
.event-row:focus-visible {
  background: rgba(var(--v-theme-on-surface), var(--v-hover-opacity));
}
</style>
