<template>
  <div class="trend-bars" :style="{ height: `${height}px` }">
    <svg
      class="trend-svg"
      :viewBox="`0 0 ${W} ${height}`"
      preserveAspectRatio="none"
      role="img"
      :aria-label="ariaLabel"
      @mouseleave="hover = null"
    >
      <line class="baseline" x1="0" :x2="W" :y1="height - 0.5" :y2="height - 0.5" />
      <template v-for="(bar, i) in bars" :key="buckets[i].at">
        <rect
          v-for="seg in bar.segments"
          :key="seg.cls"
          :class="seg.cls"
          :x="bar.x"
          :y="seg.y"
          :width="bar.w"
          :height="seg.h"
        />
        <line v-if="bar.tick != null" class="tick" :x1="bar.x" :x2="bar.x + bar.w" :y1="bar.tick" :y2="bar.tick" />
        <rect
          class="hit"
          :x="i * slot"
          y="0"
          :width="slot"
          :height="height"
          @mouseenter="hover = i"
          @focus="hover = i"
        />
      </template>
      <line v-if="intervalY != null" class="interval" x1="0" :x2="W" :y1="intervalY" :y2="intervalY" />
    </svg>
    <div v-if="hover !== null" class="tip text-caption" :style="tipStyle">
      <div class="font-weight-medium">{{ bucketTime(buckets[hover].at) }}</div>
      <div v-for="line in tipLines(buckets[hover])" :key="line">{{ line }}</div>
    </div>
    <div class="axis text-caption text-medium-emphasis d-flex">
      <span>{{ bucketTime(buckets[0]?.at) }}</span>
      <v-spacer />
      <span>{{ bucketTime(buckets[buckets.length - 1]?.at) }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { formatNumber, formatMs, formatSpan } from '@/models/system'

// One trend from the hourly rollups. mode cloud: stacked call counts (ok,
// rate-limited, failed). mode job: average run time per bucket, a tick at the
// longest run and a dashed line at the job's interval; a bucket with a failed
// run is drawn in the error color. Only real points: an empty bucket draws
// nothing.
const props = defineProps({
  buckets: { type: Array, default: () => [] }, // trendBuckets() output
  mode: { type: String, default: 'cloud' }, // cloud | job
  intervalMs: { type: Number, default: null },
  height: { type: Number, default: 120 },
  label: { type: String, default: 'Trend' },
  hourly: { type: Boolean, default: true } // bucket times with the hour (24 h, 7 days) or the day only
})

const W = 600
const PAD_TOP = 6
const hover = ref(null)
const slot = computed(() => (props.buckets.length ? W / props.buckets.length : W))
const barW = computed(() => Math.max(1, slot.value * 0.75))
const plotH = computed(() => props.height - PAD_TOP - 1)

const scaleMax = computed(() => {
  if (props.mode === 'cloud') return Math.max(1, ...props.buckets.map((b) => b.count))
  const values = props.buckets.flatMap((b) => [b.maxMs ?? 0, b.avgMs ?? 0])
  // Keep the interval line on the chart when runs are shorter than it.
  return Math.max(1, ...values, props.intervalMs && Math.max(...values) > props.intervalMs / 4 ? props.intervalMs : 0)
})
const y = (v) => PAD_TOP + plotH.value - (v / scaleMax.value) * plotH.value

const bars = computed(() => props.buckets.map((b, i) => {
  const x = i * slot.value + (slot.value - barW.value) / 2
  const bar = { x, w: barW.value, segments: [], tick: null }
  if (b.empty) return bar
  if (props.mode === 'cloud') {
    let base = 0
    for (const [key, cls] of [['ok', 'seg-ok'], ['limited', 'seg-limited'], ['failed', 'seg-failed']]) {
      const v = b[key] || 0
      if (!v) continue
      const top = y(base + v)
      bar.segments.push({ cls, y: top, h: Math.max(0.5, y(base) - top) })
      base += v
    }
  } else if (b.avgMs != null) {
    const top = y(b.avgMs)
    bar.segments.push({ cls: b.failed ? 'seg-failed' : b.overruns ? 'seg-limited' : 'seg-ok', y: top, h: Math.max(0.5, y(0) - top) })
    if (b.maxMs != null && b.maxMs > b.avgMs) bar.tick = y(b.maxMs)
  }
  return bar
}))

const intervalY = computed(() => (props.mode === 'job' && props.intervalMs && props.intervalMs <= scaleMax.value ? y(props.intervalMs) : null))

function bucketTime(at) {
  if (!at) return ''
  const d = new Date(at)
  return props.hourly
    ? d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function tipLines(b) {
  if (b.empty) return [props.mode === 'cloud' ? 'No calls' : 'No runs']
  if (props.mode === 'cloud') {
    const lines = [`${formatNumber(b.count)} calls`]
    if (b.limited) lines.push(`${formatNumber(b.limited)} rate-limited`)
    if (b.failed) lines.push(`${formatNumber(b.failed)} failed`)
    if (b.avgMs != null) lines.push(`${formatMs(b.avgMs)} average, ${formatMs(b.maxMs)} slowest`)
    return lines
  }
  const lines = [`${formatNumber(b.count)} run(s)`]
  if (b.avgMs != null) lines.push(`${formatSpan(b.avgMs)} average, ${formatSpan(b.maxMs)} longest`)
  if (b.overruns) lines.push(`${formatNumber(b.overruns)} over the interval`)
  if (b.failed) lines.push(`${formatNumber(b.failed)} failed`)
  if (b.limited) lines.push(`${formatNumber(b.limited)} skipped`)
  return lines
}

const tipStyle = computed(() => {
  const pct = ((hover.value + 0.5) / props.buckets.length) * 100
  return pct > 60 ? { right: `${100 - pct}%` } : { left: `${pct}%` }
})

const ariaLabel = computed(() => `${props.label}: ${props.buckets.filter((b) => !b.empty).length} of ${props.buckets.length} periods with data`)
</script>

<style scoped>
.trend-bars {
  position: relative;
  margin-bottom: 20px;
}
.trend-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.baseline {
  stroke: rgba(var(--v-border-color), var(--v-border-opacity));
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.seg-ok { fill: rgba(var(--v-theme-on-surface), 0.32); }
.seg-limited { fill: rgb(var(--v-theme-warning)); }
.seg-failed { fill: rgb(var(--v-theme-error)); }
.tick {
  stroke: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.interval {
  stroke: rgb(var(--v-theme-warning-text));
  stroke-width: 1;
  stroke-dasharray: 4 3;
  vector-effect: non-scaling-stroke;
}
.hit {
  fill: transparent;
}
.hit:hover {
  fill: rgba(var(--v-theme-on-surface), 0.06);
}
.tip {
  position: absolute;
  top: 0;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgb(var(--v-theme-surface));
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  pointer-events: none;
  white-space: nowrap;
  z-index: 1;
}
.axis {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -20px;
}
</style>
