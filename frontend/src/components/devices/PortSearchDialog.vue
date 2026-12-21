<template>
  <v-dialog
    :model-value="modelValue"
    max-width="720"
    scrollable
    :fullscreen="$vuetify.display.xs"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-card>
      <v-card-title class="d-flex align-center ga-2">
        <v-icon>mdi-map-search-outline</v-icon>
        <span>Where is it?</span>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" aria-label="Close" @click="$emit('update:modelValue', false)" />
      </v-card-title>
      <v-card-text>
        <v-text-field
          v-model="query"
          autofocus
          clearable
          variant="outlined"
          density="comfortable"
          prepend-inner-icon="mdi-magnify"
          label="MAC (or part), IP, hostname, user, vendor or port label"
          :loading="loading"
          hide-details="auto"
          :error-messages="error"
        />
        <p class="text-caption text-medium-emphasis mt-2 mb-3">
          Searches the wired devices seen on switch ports and your port notes.
        </p>

        <template v-if="results">
          <div v-if="!results.clients.length && !results.notes.length" class="text-body-2 text-medium-emphasis">
            Nothing found for "{{ searched }}".
          </div>

          <div v-if="results.clients.length" class="text-subtitle-2 mb-1">Seen on a port</div>
          <v-list v-if="results.clients.length" density="compact" class="wrap-lines mb-3">
            <v-list-item
              v-for="(c, i) in results.clients"
              :key="`c-${i}`"
              :to="portLink(c)"
              @click="$emit('update:modelValue', false)"
            >
              <template v-if="canEdit && c.state !== 'gone' && (c.ip || c.watched)" #append>
                <v-btn
                  icon="mdi-heart-plus-outline"
                  size="small"
                  variant="text"
                  aria-label="Add check"
                  title="Add a service check on this client"
                  @click.prevent.stop="addCheck(c)"
                />
                <v-btn
                  v-if="!c.watched && c.ip"
                  size="small"
                  variant="text"
                  prepend-icon="mdi-eye-plus-outline"
                  title="Watch this device: NetHelper pings it and keeps its availability"
                  @click.prevent.stop="watchClient(c)"
                >
                  Watch
                </v-btn>
              </template>
              <v-list-item-title>
                {{ c.hostname || c.profile?.os || c.vendor || c.mac }}
                <v-chip size="x-small" variant="tonal" :color="c.state === 'gone' ? 'grey' : 'success'" class="ml-1">
                  {{ c.state === 'gone' ? 'gone' : 'here' }}
                </v-chip>
                <v-chip
                  v-if="c.watched"
                  size="x-small"
                  variant="tonal"
                  class="ml-1"
                  prepend-icon="mdi-eye-outline"
                  :to="`/devices/${c.watched.id}`"
                  :title="`Watched device, ${c.watched.status || 'not checked yet'}`"
                  @click.stop="$emit('update:modelValue', false)"
                >
                  {{ c.watched.name }}
                </v-chip>
              </v-list-item-title>
              <v-list-item-subtitle>
                {{ c.device.name }} port {{ c.portLabel }} · {{ c.mac }}<span v-if="c.ip"> · {{ c.ip }}</span>
                · {{ c.state === 'gone' ? `left ${timeAgo(c.goneAt)}` : `seen ${timeAgo(c.lastSeen)}` }}
              </v-list-item-subtitle>
            </v-list-item>
          </v-list>

          <div v-if="results.notes.length" class="text-subtitle-2 mb-1">Port notes</div>
          <v-list v-if="results.notes.length" density="compact" class="wrap-lines">
            <v-list-item
              v-for="(n, i) in results.notes"
              :key="`n-${i}`"
              :to="portLink(n)"
              @click="$emit('update:modelValue', false)"
            >
              <v-list-item-title>{{ n.label || '(no label)' }}</v-list-item-title>
              <v-list-item-subtitle>
                {{ n.device.name }} port {{ n.portLabel }}<span v-if="n.location"> · {{ n.location }}</span><span v-if="n.owner"> · {{ n.owner }}</span>
              </v-list-item-subtitle>
            </v-list-item>
          </v-list>
        </template>
      </v-card-text>
    </v-card>
  </v-dialog>
  <WatchDeviceDialog v-model="watchOpen" :seed="watchSeed" @watched="onWatched" />
  <CheckFormDialog v-model="checkOpen" :seed="checkSeed" @saved="onCheckSaved" />
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import WatchDeviceDialog from '@/components/devices/WatchDeviceDialog.vue'
import CheckFormDialog from '@/components/checks/CheckFormDialog.vue'
import { clientCheckSeed } from '@/models/checks'
import portsService from '@/services/ports.service'
import { timeAgo } from '@/models/activity'

const props = defineProps({
  modelValue: { type: Boolean, default: false }
})
defineEmits(['update:modelValue'])

// Watch a found client (operator+): opens the Watch dialog prefilled from the sighting
const authStore = useAuthStore()
const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))
const watchOpen = ref(false)
const watchSeed = ref(null)
const watchClient = (c) => {
  watchSeed.value = { name: c.hostname || '', hostname: c.hostname, ipAddress: c.ip, macAddress: c.mac, vendor: c.vendor, profile: c.profile }
  watchOpen.value = true
}
const checkOpen = ref(false)
const checkSeed = ref(null)
const addCheck = (c) => {
  checkSeed.value = clientCheckSeed(c)
  checkOpen.value = true
}
const notifications = useNotificationsStore()
const onCheckSaved = (row) => notifications.showSuccess(`Added the check ${row.name}`)
const onWatched = () => {
  if (searched.value) run(searched.value)
}

const query = ref('')
const searched = ref('')
const results = ref(null)
const loading = ref(false)
const error = ref('')
let timer = null
let seq = 0

function portLink(row) {
  return { path: `/devices/${row.device.id}`, query: { tab: 'ports', port: row.portLabel || row.port } }
}

async function run(q) {
  const mine = ++seq
  loading.value = true
  try {
    const data = await portsService.search(q)
    if (mine !== seq) return // a newer search is on its way
    results.value = data
    searched.value = q
    error.value = ''
  } catch (e) {
    if (mine === seq) error.value = e.userMessage || 'Search failed'
  } finally {
    if (mine === seq) loading.value = false
  }
}

watch(query, (value) => {
  clearTimeout(timer)
  const q = (value || '').trim()
  if (q.length < 2) {
    results.value = null
    error.value = ''
    return
  }
  timer = setTimeout(() => run(q), 350)
})

watch(() => props.modelValue, (open) => {
  if (!open) clearTimeout(timer)
})
onUnmounted(() => clearTimeout(timer))
</script>
