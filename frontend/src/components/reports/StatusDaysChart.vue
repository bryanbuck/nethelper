<template>
  <div>
    <div class="d-flex flex-wrap ga-3 text-caption text-medium-emphasis mb-2">
      <span><i class="swatch seg-offline" /> Offline</span>
      <span><i class="swatch seg-warning" /> Warning</span>
      <span>Hours added over the devices counted, {{ weekly ? 'per week' : 'per day' }}</span>
    </div>
    <div class="plot">
      <div class="y-axis text-caption text-medium-emphasis" aria-hidden="true">
        <span>{{ top.toLocaleString() }} h</span><span>0</span>
      </div>
      <div class="area" @mouseleave="active = null">
        <div class="grid-line" />
        <button
          v-for="(c, i) in columns"
          :key="c.from"
          type="button"
          class="slot"
          :aria-label="[dateText(c), ...lines(c)].join(', ')"
          @mouseenter="active = i"
          @focus="active = i"
          @blur="active = null"
        >
          <span class="bar">
            <i v-if="c.offlineHours" class="seg seg-offline" :style="{ height: heightOf(c.offlineHours) }" />
            <i v-if="c.warningHours" class="seg seg-warning" :style="{ height: heightOf(c.warningHours) }" />
          </span>
        </button>
        <div v-if="active !== null" class="tip text-caption" :style="tipStyle">
          <div class="font-weight-medium">{{ dateText(columns[active]) }}</div>
          <div v-for="line in lines(columns[active])" :key="line">{{ line }}</div>
        </div>
      </div>
    </div>
    <div class="x-axis d-flex text-caption text-medium-emphasis">
      <span>{{ short(columns[0]?.from) }}</span><v-spacer /><span>{{ short(columns[columns.length - 1]?.to) }}</span>
    </div>
    <p v-if="quiet" class="text-body-2 text-medium-emphasis mt-2 mb-0">No time offline or in warning was recorded.</p>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { dayColumns, formatDay, formatPercent, niceCeil, shareSummary } from '@/models/reports'

const props = defineProps({ points: { type: Array, required: true } })

const active = ref(null)
const columns = computed(() => dayColumns(props.points))
const weekly = computed(() => columns.value.length > 0 && columns.value.length < props.points.length)
const highest = computed(() => Math.max(0, ...columns.value.map((c) => c.offlineHours + c.warningHours)))
const top = computed(() => niceCeil(highest.value))
const quiet = computed(() => highest.value === 0)

const heightOf = (hours) => `${(hours / top.value) * 100}%`
const short = (day) => formatDay(day, { month: 'short', day: 'numeric' })
const dateText = (c) => (c.from === c.to ? formatDay(c.from) : `${short(c.from)} to ${formatDay(c.to)}`)
const lines = (c) => [`Availability ${formatPercent(c.availability)}`, ...shareSummary(c.shares), ...(c.estimated ? ['Estimated from logged status changes'] : [])]

const tipStyle = computed(() => {
  const pct = ((active.value + 0.5) / columns.value.length) * 100
  return pct > 55 ? { right: `${100 - pct}%` } : { left: `${pct}%` }
})
</script>

<style scoped>
.plot {
  display: flex;
  height: 140px;
  gap: 8px;
}

.y-axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  text-align: right;
  white-space: nowrap;
}

.area {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  border-bottom: 1px solid rgba(var(--v-border-color), 0.3);
}

.grid-line {
  position: absolute;
  inset: 0 0 auto;
  border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}

.slot {
  display: flex;
  flex: 1 1 0;
  justify-content: center;
  align-items: flex-end;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
}

.slot:hover,
.slot:focus-visible {
  background: rgba(var(--v-theme-on-surface), 0.06);
  outline: none;
}

.bar {
  display: flex;
  flex-direction: column-reverse;
  gap: 2px;
  width: 70%;
  max-width: 24px;
  height: 100%;
}

.seg {
  display: block;
  min-height: 2px;
  flex: none;
}

.seg:last-child { border-radius: 4px 4px 0 0; }
.seg-offline { background: rgb(var(--v-theme-error)); }
.seg-warning { background: rgb(var(--v-theme-warning)); }

.swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
}

.x-axis { padding-left: 48px; }

.tip {
  position: absolute;
  top: 0;
  z-index: 2;
  padding: 6px 10px;
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 4px;
  background: rgb(var(--v-theme-surface));
  pointer-events: none;
  white-space: nowrap;
}
</style>
