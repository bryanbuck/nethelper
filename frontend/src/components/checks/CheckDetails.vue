<template>
  <!-- An expanded check row: what the last run saw and its recent status changes. -->
  <div class="pa-3">
    <v-progress-linear v-if="loading" indeterminate color="primary" class="mb-2" />
    <v-alert v-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
    <v-row v-if="detail" dense>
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
import checksService from '@/services/checks.service'
import { timeAgo } from '@/models/activity'
import { checkStatusInfo, targetText, checkSummary, intervalLabel, resultDataLines } from '@/models/checks'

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
</script>
