<template>
  <!-- Per calendar month: availability as Reports show it, beside the hourly ping history; nothing until there is some -->
  <v-row v-if="rows.length || error" class="mt-4">
    <v-col cols="12">
      <v-card>
        <v-card-title class="d-flex flex-wrap align-center ga-2">
          <v-icon>mdi-calendar-check-outline</v-icon>
          Availability by month
          <v-spacer />
          <v-btn variant="text" size="small" :to="{ query: { tab: 'history' } }">History</v-btn>
        </v-card-title>
        <v-card-text>
          <v-alert v-if="error" type="warning" variant="tonal" density="compact" class="mb-2">
            Couldn't load monthly availability: {{ error }}
            <template #append>
              <v-btn variant="text" size="small" @click="load">Retry</v-btn>
            </template>
          </v-alert>
          <v-table v-if="rows.length" density="compact" class="table-stack">
            <thead>
              <tr>
                <th>Month</th>
                <th>Availability</th>
                <th>Time in each status</th>
                <th>Outages</th>
                <th>Ping replies</th>
                <th>Average response</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.key">
                <td>
                  {{ r.label }}<span v-if="r.current" class="text-medium-emphasis"> (so far)</span>
                </td>
                <td data-label="Availability" class="text-no-wrap font-weight-medium">{{ formatPercent(r.status?.availability) }}{{ r.status?.estimated ? ' *' : '' }}</td>
                <td data-label="Time in each status"><ShareBar v-if="r.status" :shares="r.status.shares" /><template v-else>—</template></td>
                <td data-label="Outages" class="text-no-wrap">{{ r.status ? r.status.outages : '—' }}</td>
                <td data-label="Ping replies" class="text-no-wrap">{{ r.replyText }}</td>
                <td data-label="Average response" class="text-no-wrap">{{ r.avgText }}</td>
              </tr>
            </tbody>
          </v-table>
          <p v-if="rows.length" class="text-caption text-medium-emphasis mt-2 mb-0">
            Availability is time online divided by time online plus offline, by the status shown on the Devices page, as in
            <router-link to="/reports/availability">Reports</router-link>. Ping replies are the share of all pings answered,
            kept for {{ retentionDays }} days; a device its cloud reports online can miss every one.
            <template v-if="rows.some((r) => r.status?.estimated)">* Partly estimated from logged status changes.</template>
          </p>
        </v-card-text>
      </v-card>
    </v-col>
  </v-row>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import deviceService from '@/services/device.service'
import ShareBar from '@/components/reports/ShareBar.vue'
import { monthRows, browserTimeZone } from '@/models/ping-history'
import { formatPercent } from '@/models/reports'

const props = defineProps({
  deviceId: { type: String, required: true }
})

const data = ref(null)
const error = ref(null)
let seq = 0

async function load() {
  const mine = ++seq
  error.value = null
  try {
    // The server returns only months it has data for (at most 13).
    const result = await deviceService.getDeviceAvailability(props.deviceId, { tz: browserTimeZone(), months: 13 })
    if (mine === seq) data.value = result
  } catch (err) {
    if (mine === seq) error.value = err.userMessage || err.message || 'unknown error'
  }
}

const rows = computed(() => monthRows(data.value?.months, data.value?.status?.months))
const retentionDays = computed(() => data.value?.retentionDays ?? 90)

watch(() => props.deviceId, () => {
  data.value = null
  load()
}, { immediate: true })

// The current month moves on: reload every 10 minutes (the history's write interval).
const timer = setInterval(() => {
  if (document.visibilityState === 'visible') load()
}, 10 * 60 * 1000)
onUnmounted(() => clearInterval(timer))
</script>
