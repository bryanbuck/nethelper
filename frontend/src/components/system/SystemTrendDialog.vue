<template>
  <v-dialog :model-value="modelValue" max-width="720" :fullscreen="xs" @update:model-value="emit('update:modelValue', $event)">
    <v-card>
      <v-card-title class="d-flex flex-wrap align-center ga-2">
        <span class="text-subtitle-1">{{ title }}</span>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" size="small" aria-label="Close" @click="emit('update:modelValue', false)" />
      </v-card-title>
      <v-card-text>
        <div class="d-flex flex-wrap align-center ga-2 mb-3">
          <v-btn-toggle v-model="range" mandatory density="compact" variant="outlined" divided>
            <v-btn v-for="r in TREND_RANGES" :key="r.value" :value="r.value" size="small">{{ r.label }}</v-btn>
          </v-btn-toggle>
          <v-spacer />
          <v-progress-circular v-if="loading" indeterminate size="18" width="2" />
        </div>
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}</v-alert>
        <template v-if="data">
          <div class="text-body-2 mb-2">{{ summary }}</div>
          <TrendBars
            :buckets="buckets"
            :mode="kind"
            :interval-ms="data.intervalMs"
            :hourly="range === '24h' || range === '7d'"
            :label="title"
          />
          <div class="legend d-flex flex-wrap ga-3 text-caption text-medium-emphasis">
            <template v-if="kind === 'cloud'">
              <span><i class="swatch seg-ok" /> Succeeded</span>
              <span><i class="swatch seg-limited" /> Rate-limited</span>
              <span><i class="swatch seg-failed" /> Failed</span>
            </template>
            <template v-else>
              <span><i class="swatch seg-ok" /> Average run time</span>
              <span><i class="swatch seg-limited" /> Over the interval</span>
              <span><i class="swatch seg-failed" /> A run failed</span>
              <span><i class="swatch swatch-tick" /> Longest run</span>
              <span v-if="data.intervalMs"><i class="swatch swatch-interval" /> Interval</span>
            </template>
          </div>
          <div class="text-caption text-medium-emphasis mt-3">
            Counted per hour and kept for {{ data.retentionDays }} days{{ bucketNote }}. The hour in progress is included.
            <template v-if="!data.points.length"> Nothing recorded yet in this period: rollups start when the server runs this version.</template>
          </div>
        </template>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useDisplay } from 'vuetify'
import systemService from '@/services/system.service'
import TrendBars from '@/components/system/TrendBars.vue'
import {
  TREND_RANGES, trendBuckets, trendTotals, cloudTrendText, jobTrendText
} from '@/models/system'

// The hourly trend of one cloud integration's API calls or one recurring
// job's runs (GET /system/history), loaded only while the dialog is open.
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  kind: { type: String, required: true }, // cloud | job
  trendKey: { type: String, default: null },
  title: { type: String, default: 'Trend' }
})
const emit = defineEmits(['update:modelValue'])
const { xs } = useDisplay()

const range = ref('24h')
const data = ref(null)
const loading = ref(false)
const error = ref(null)
let seq = 0

async function load() {
  if (!props.modelValue || !props.trendKey) return
  const mine = ++seq
  loading.value = true
  error.value = null
  try {
    const result = await systemService.getHistory({ kind: props.kind, key: props.trendKey, range: range.value })
    if (mine === seq) data.value = result
  } catch (e) {
    if (mine === seq) error.value = e.message
  } finally {
    if (mine === seq) loading.value = false
  }
}

watch(() => [props.modelValue, props.trendKey, props.kind], ([open]) => {
  if (open) {
    data.value = null
    load()
  }
}, { immediate: true })
watch(range, load)

const buckets = computed(() => (data.value ? trendBuckets(data.value.points, data.value) : []))
const totals = computed(() => trendTotals(data.value?.points))
const summary = computed(() => (props.kind === 'cloud'
  ? cloudTrendText(totals.value)
  : jobTrendText(totals.value, data.value?.intervalMs)))
const bucketNote = computed(() => {
  const def = TREND_RANGES.find((r) => r.value === range.value)
  if (!def || def.bucketMs === 3600e3) return ''
  return def.bucketMs === 6 * 3600e3 ? ', drawn in 6-hour bars' : ', drawn one bar per day'
})
</script>

<style scoped>
.swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  vertical-align: -1px;
  margin-right: 2px;
}
.seg-ok { background: rgba(var(--v-theme-on-surface), 0.32); }
.seg-limited { background: rgb(var(--v-theme-warning)); }
.seg-failed { background: rgb(var(--v-theme-error)); }
.swatch-tick {
  height: 2px;
  vertical-align: 3px;
  background: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}
.swatch-interval {
  height: 0;
  border-top: 1px dashed rgb(var(--v-theme-warning-text));
  border-radius: 0;
  vertical-align: 3px;
}
</style>
