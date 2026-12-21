<template>
  <!-- An expanded check row: what the last run saw and its recent status changes. -->
  <div class="pa-3">
    <v-progress-linear v-if="loading" indeterminate color="primary" class="mb-2" />
    <v-alert v-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
    <v-row v-if="detail" dense>
      <!-- Hourly results and latency (GET /checks/:id/history) -->
      <v-col cols="12">
        <div class="d-flex flex-wrap align-center ga-2 mb-1">
          <span class="text-subtitle-2">History</span>
          <v-btn-toggle v-model="range" density="compact" variant="outlined" divided mandatory>
            <v-btn v-for="r in CHECK_HISTORY_RANGES" :key="r.value" :value="r.value" size="small">{{ xs ? r.short : r.label }}</v-btn>
          </v-btn-toggle>
          <template v-if="historyData">
            <v-chip size="small" variant="tonal" :color="availability.color">Available {{ availability.text }}</v-chip>
            <span class="text-caption text-medium-emphasis">{{ historyText }}</span>
          </template>
        </div>
        <v-alert v-if="historyError" type="warning" variant="tonal" density="compact">{{ historyError }}</v-alert>
        <CheckLatencyChart v-else-if="historyData" :points="historyData.points" :from="historyData.from" :to="historyData.to" />
      </v-col>
      <v-col cols="12" md="6">
        <div class="text-subtitle-2 mb-1">Last run</div>
        <v-list density="compact" class="wrap-lines bg-transparent">
          <v-list-item title="Checks" :subtitle="`${targetText(detail)} · ${checkSummary(detail)}`" />
          <v-list-item title="Result" :subtitle="detail.lastResult || 'Not run yet'" />
          <v-list-item
            v-if="detail.lastCheckedAt"
            title="When"
            :subtitle="`${timeAgo(detail.lastCheckedAt)}${detail.lastLatencyMs != null ? ` · ${detail.lastLatencyMs} ms` : ''} · from the NetHelper server`"
          />
          <v-list-item v-for="line in dataLines" :key="line.title" :title="line.title" :subtitle="line.value" />
          <v-list-item
            title="Schedule"
            :subtitle="`Every ${intervalLabel(detail.intervalSeconds)}, ${detail.timeoutSeconds} s timeout, down after ${detail.failuresToDown} failure${detail.failuresToDown === 1 ? '' : 's'} in a row${detail.failures ? ` (${detail.failures} now)` : ''}`"
          />
        </v-list>
      </v-col>
      <v-col cols="12" md="6">
        <div class="text-subtitle-2 mb-1">Status changes</div>
        <div v-if="!detail.events?.length" class="text-body-2 text-medium-emphasis">None yet.</div>
        <v-list v-else density="compact" class="wrap-lines bg-transparent">
          <v-list-item v-for="event in detail.events" :key="event.id" :subtitle="event.message || ''">
            <template #prepend>
              <v-icon :color="checkStatusInfo(event.status).color" size="18">{{ checkStatusInfo(event.status).icon }}</v-icon>
            </template>
            <v-list-item-title>
              {{ checkStatusInfo(event.status).label }}
              <span class="text-caption text-medium-emphasis">· {{ timeAgo(event.occurredAt) }}</span>
            </v-list-item-title>
          </v-list-item>
        </v-list>
      </v-col>
    </v-row>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useDisplay } from 'vuetify'
import checksService from '@/services/checks.service'
import { timeAgo } from '@/models/activity'
import {
  checkStatusInfo, targetText, checkSummary, intervalLabel, resultDataLines, CHECK_HISTORY_RANGES, checkAvailabilityInfo
} from '@/models/checks'
import CheckLatencyChart from '@/components/checks/CheckLatencyChart.vue'

const props = defineProps({
  checkId: { type: String, required: true },
  // Bumped by the parent when the check ran again, to reload.
  version: { type: [String, Number, Date], default: null }
})

const detail = ref(null)
const loading = ref(false)
const error = ref('')

const dataLines = computed(() => resultDataLines(detail.value))

async function load() {
  loading.value = true
  try {
    detail.value = await checksService.get(props.checkId)
    error.value = ''
  } catch (e) {
    error.value = e.userMessage || 'Could not load the check'
  } finally {
    loading.value = false
  }
}

watch(() => [props.checkId, props.version], load, { immediate: true })

const { xs } = useDisplay()
const range = ref('24h')
const historyData = ref(null)
const historyError = ref('')
const availability = computed(() => checkAvailabilityInfo(historyData.value?.totals))
const historyText = computed(() => {
  const t = historyData.value?.totals
  if (!t?.runs) return ''
  return [
    `${t.runs} run${t.runs === 1 ? '' : 's'}`,
    t.down && `${t.down} failed`,
    t.degraded && `${t.degraded} degraded`,
    t.avgMs != null && `average ${t.avgMs} ms`
  ].filter(Boolean).join(' · ')
})
async function loadHistory() {
  try {
    historyData.value = await checksService.history(props.checkId, range.value)
    historyError.value = ''
  } catch (e) {
    historyError.value = e.userMessage || 'Could not load the history'
  }
}
watch(() => [props.checkId, props.version, range.value], loadHistory, { immediate: true })
</script>
