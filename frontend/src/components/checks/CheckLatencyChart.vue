<template>
  <!-- A check's hourly latency over a window, drawn like the History tab's
       Response time lane: per column a band (min to max, or the range of
       hourly averages when hours are folded), a tick at the average, red where
       runs failed. Only real points: a time without runs draws nothing. -->
  <div class="check-chart" @mouseleave="hover = null">
    <div class="d-flex text-caption text-medium-emphasis mb-1">
      <span>Latency, up to {{ scale }} ms{{ bucketHours > 1 ? ` · ${bucketHours} h columns` : '' }}</span>
    </div>
    <div class="chart-track" role="img" :aria-label="ariaLabel">
      <div
        v-for="c in columns"
        :key="c.point.at"
        class="rtt-column"
        :class="`rtt-${c.col.state}`"
        :style="spanStyle(c.point)"
        @mousemove="showTip($event, c.point)"
      >
        <div v-if="c.col.band" class="rtt-band" :style="{ bottom: `${c.col.band.bottom}%`, height: `${c.col.band.height}%` }" />
        <div v-if="c.col.avg != null" class="rtt-avg" :style="{ bottom: `${c.col.avg}%` }" />
        <div v-if="c.col.clipped" class="rtt-clipped" />
      </div>
      <div v-if="!columns.length" class="empty text-caption text-medium-emphasis">No runs recorded in this time</div>
    </div>
    <div class="d-flex text-caption text-medium-emphasis mt-1">
      <span>{{ fmt(fromMs) }}</span>
      <v-spacer />
      <span>{{ fmt(toMs) }}</span>
    </div>
    <div v-if="hover" class="chart-tip text-caption" :style="tipStyle">
      <div v-for="(line, i) in hover.lines" :key="i" :class="i === 0 && 'font-weight-medium'">{{ line }}</div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { format, isSameDay } from 'date-fns'
import { HOUR_MS, rttBucketMs, rttGroup, rttScale, rttColumn } from '@/models/ping-history'
import { checkLatencyPoint, checkLatencyLines } from '@/models/checks'

const props = defineProps({
  points: { type: Array, default: () => [] }, // GET /checks/:id/history points
  from: { type: String, required: true },
  to: { type: String, required: true }
})

// About one column per 5 px of a details panel half a desktop wide.
const MAX_COLUMNS = 120
const fromMs = computed(() => Date.parse(props.from))
const toMs = computed(() => Date.parse(props.to))
const bucket = computed(() => rttBucketMs(toMs.value - fromMs.value, MAX_COLUMNS))
const bucketHours = computed(() => bucket.value / HOUR_MS)
const grouped = computed(() => rttGroup(props.points.map(checkLatencyPoint), bucket.value))
const scale = computed(() => rttScale(grouped.value))
const columns = computed(() => grouped.value.map((point) => ({ point, col: rttColumn(point, scale.value) })))

const pct = (t) => Math.min(100, Math.max(0, ((t - fromMs.value) / (toMs.value - fromMs.value)) * 100))
const spanStyle = (point) => {
  const start = Date.parse(point.at)
  const left = pct(start)
  return { left: `${left}%`, width: `${Math.max(pct(start + point.spanMs) - left, 0.3)}%` }
}

const fmt = (t) => (Number.isFinite(t) ? format(new Date(t), isSameDay(new Date(t), new Date()) ? 'HH:mm' : 'MMM d, HH:mm') : '')
const ariaLabel = computed(() => `Latency per ${bucketHours.value > 1 ? `${bucketHours.value} hours` : 'hour'}, ${columns.value.length} columns`)

const hover = ref(null)
const showTip = (e, point) => {
  const start = Date.parse(point.at)
  hover.value = { x: e.clientX, y: e.clientY, lines: [`${fmt(start)} – ${format(new Date(start + point.spanMs), 'HH:mm')}`, ...checkLatencyLines(point)] }
}
const tipStyle = computed(() => hover.value && {
  left: `${Math.max(8, Math.min(hover.value.x + 12, window.innerWidth - 300))}px`,
  top: `${hover.value.y + 12}px`
})
</script>

<style scoped>
.chart-track {
  position: relative;
  height: 72px;
  border-radius: 4px;
  overflow: hidden;
  background: rgba(var(--v-border-color), calc(var(--v-border-opacity) * 0.6));
}
.empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.rtt-column {
  position: absolute;
  top: 0;
  bottom: 0;
}
.rtt-column.rtt-loss {
  background: rgba(var(--v-theme-warning), 0.22);
}
.rtt-column.rtt-down {
  background: rgba(var(--v-theme-error), 0.35);
}
.rtt-band {
  position: absolute;
  left: 15%;
  right: 15%;
  border-radius: 1px;
  background: rgba(var(--v-theme-primary), 0.35);
}
.rtt-avg {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: rgb(var(--v-theme-primary-text));
}
.rtt-clipped {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: rgb(var(--v-theme-primary-text));
}
.chart-tip {
  position: fixed;
  z-index: 2000;
  max-width: min(300px, calc(100vw - 16px));
  padding: 6px 10px;
  border-radius: 4px;
  pointer-events: none;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
}
</style>
