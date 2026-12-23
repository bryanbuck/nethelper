<template>
  <v-card elevation="2" class="device-status-chart">
    <v-card-title class="d-flex align-center">
      <v-icon class="mr-2" color="primary">mdi-chart-areaspline</v-icon>
      Device Status
      <span class="text-caption text-medium-emphasis ml-2">Last {{ TREND_DAYS }} days and now</span>
    </v-card-title>

    <v-divider />

    <v-card-text>
      <div v-if="devicesStore.loading && !segments.length" class="d-flex justify-center align-center empty-box">
        <v-progress-circular indeterminate color="primary" />
      </div>

      <div v-else-if="!segments.length" class="d-flex flex-column justify-center align-center empty-box text-medium-emphasis">
        <v-icon size="48" class="mb-2">mdi-devices</v-icon>
        No devices in inventory yet
      </div>

      <div v-else class="status-trend">
        <div class="trend-plot">
          <Line v-if="hasTrend" :data="chartData" :options="chartOptions" :plugins="[alignBar]" role="img" :aria-label="trendLabel" />
          <div v-else class="trend-note text-body-2 text-medium-emphasis">{{ emptyText }}</div>
        </div>

        <!-- The chart's last value, widened into a bar: the breakdown right now -->
        <div class="now">
          <div class="now-bar" :style="{ marginTop: `${hasTrend ? plotTop : 0}px` }">
            <router-link
              v-for="s in segments"
              :key="s.key"
              class="now-segment"
              :to="linkOf(s)"
              :style="{ flexGrow: s.count, background: colorOf(s) }"
              :title="`${s.label}: ${s.count.toLocaleString()} (${percentText(s.percent)})`"
              tabindex="-1"
              aria-hidden="true"
            />
          </div>
          <div class="now-label text-caption font-weight-medium">Now</div>
        </div>

        <!-- Key to the chart and the bar's figures, in the same order -->
        <ul class="now-key" aria-label="Device status now">
          <li v-for="s in segments" :key="s.key">
            <router-link :to="linkOf(s)" class="key-row">
              <i class="key-swatch" :style="{ background: colorOf(s) }" />
              <span>
                <span class="d-block"><strong class="key-percent">{{ percentText(s.percent) }}</strong> {{ s.label }}</span>
                <span class="d-block text-caption text-medium-emphasis">{{ s.count.toLocaleString() }} {{ s.count === 1 ? 'device' : 'devices' }}</span>
              </span>
            </router-link>
          </li>
        </ul>
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup>
// Share of device time in each status per day, from the recorded status history,
// beside the share of devices in each status right now (the counts the tiles use).
import { computed, onMounted, ref, watch } from 'vue'
import { useTheme } from 'vuetify'
import { Chart as ChartJS, LineController, LineElement, PointElement, CategoryScale, LinearScale, Filler, Tooltip } from 'chart.js'
import { Line } from 'vue-chartjs'
import { useDevicesStore } from '@/stores/devices'
import reportsService from '@/services/reports.service'
import { formatDay } from '@/models/reports'
import { TREND_DAYS, TREND_STATUSES, currentShares, percentText, trendPoints } from '@/models/status-trend'

ChartJS.register(LineController, LineElement, PointElement, CategoryScale, LinearScale, Filler, Tooltip)

// Room for the dates under the plot; the bar ends at the same line (.now-label)
const AXIS_HEIGHT = 24
// ...and starts at the 100% line, wherever Chart.js puts it
const plotTop = ref(0)
const alignBar = { id: 'alignBar', afterLayout: (chart) => { plotTop.value = Math.round(chart.chartArea.top) } }
const RELOAD_AFTER_MS = 10 * 60 * 1000

const devicesStore = useDevicesStore()
const theme = useTheme()

const history = ref(null)
const state = ref('loading') // loading | ready | failed
let loadedAt = 0

const load = async () => {
  loadedAt = Date.now()
  try {
    history.value = await reportsService.statusDays({ period: `${TREND_DAYS}d` })
    state.value = 'ready'
  } catch {
    // Keep a trend already shown; the bar works without one.
    if (!history.value) state.value = 'failed'
  }
}
onMounted(load)
// The dashboard refreshes the counts while it is open; the days follow, less often.
watch(() => devicesStore.stats, () => { if (Date.now() - loadedAt > RELOAD_AFTER_MS) load() })

// Top to bottom, as the stack reads
const segments = computed(() => currentShares(devicesStore.stats).reverse())
const points = computed(() => trendPoints(history.value))
const hasTrend = computed(() => points.value.filter((p) => p.shares).length > 1)
const emptyText = computed(() => {
  if (state.value === 'loading') return 'Loading the history…'
  if (state.value === 'failed') return "The status history couldn't be loaded."
  if (history.value?.recording === false) return 'Status history is turned off on the server.'
  return 'The trend appears after a second day of recorded status.'
})
const trendLabel = computed(() => {
  const last = [...points.value].reverse().find((p) => p.shares)
  return `Share of device time in each status per day, ${formatDay(points.value[0].day)} to ${formatDay(last.day)}. Latest day: ${percentText(last.shares.online)} online, ${percentText(last.shares.offline)} offline.`
})

const linkOf = (s) => ({ path: '/devices', query: { status: s.key } })

// Chart.js paints a canvas, so it needs real colors, not CSS variables: read
// them from the current theme (the chart redraws when the theme changes).
const colors = computed(() => theme.current.value.colors)
function alpha (hex, opacity) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`
}
const colorOf = (s) => (s.color ? colors.value[s.color] : alpha(colors.value['on-surface'], 0.38))

const chartData = computed(() => ({
  labels: points.value.map((p) => formatDay(p.day, { month: 'short', day: 'numeric' })),
  datasets: TREND_STATUSES
    .filter((s) => points.value.some((p) => p.shares?.[s.key] > 0))
    .map((s, i) => ({
      label: s.label,
      data: points.value.map((p) => (p.shares ? p.shares[s.key] : null)),
      fill: i === 0 ? 'origin' : '-1',
      backgroundColor: alpha(colors.value[s.color], 0.75),
      borderColor: colors.value[s.color],
      borderWidth: 1,
      pointRadius: 0,
      pointHoverRadius: 4
    }))
}))

const chartOptions = computed(() => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  interaction: { mode: 'index', intersect: false },
  scales: {
    x: {
      grid: { display: false },
      ticks: { color: alpha(colors.value['on-surface'], 0.7), maxRotation: 0, autoSkipPadding: 24 },
      afterFit: (axis) => { axis.height = AXIS_HEIGHT }
    },
    y: {
      stacked: true,
      min: 0,
      max: 100,
      grid: { color: alpha(colors.value['on-surface'], 0.12) },
      ticks: { color: alpha(colors.value['on-surface'], 0.7), stepSize: 25, callback: (v) => `${v}%` }
    }
  },
  plugins: {
    legend: { display: false },
    tooltip: {
      // Same order as the stack
      itemSort: (a, b) => b.datasetIndex - a.datasetIndex,
      callbacks: {
        title: ([item]) => (item ? formatDay(points.value[item.dataIndex].day) : ''),
        label: (item) => `${item.dataset.label}: ${percentText(item.raw)} of the time`,
        footer: ([item]) => (item && points.value[item.dataIndex].estimated ? 'Estimated from logged status changes' : '')
      }
    }
  }
}))
</script>

<style scoped>
.empty-box {
  height: 260px;
}

.status-trend {
  display: flex;
  gap: 0 4px;
}

.trend-plot {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
  height: 260px;
}

.trend-note {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  text-align: center;
}

.now {
  display: flex;
  flex: 0 0 72px;
  flex-direction: column;
  height: 260px;
}

.now-bar {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
}

/* A single device still shows in a large fleet */
.now-segment {
  flex: 1 1 0;
  min-height: 3px;
}

.now-segment:hover {
  filter: brightness(1.1);
}

.now-label {
  height: 24px;
  line-height: 24px;
  text-align: center;
}

.now-key {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  margin: 0 0 24px 12px;
  padding: 0;
  list-style: none;
  white-space: nowrap;
}

.key-row {
  display: flex;
  gap: 8px;
  color: inherit;
  text-decoration: none;
}

.key-row:hover {
  text-decoration: underline;
}

.key-swatch {
  flex: none;
  width: 12px;
  height: 12px;
  margin-top: 6px;
  border-radius: 2px;
}

.key-percent {
  font-size: 1.125rem;
}

/* Phones: the figures go under the chart */
@media (max-width: 599.98px) {
  .status-trend {
    flex-wrap: wrap;
  }

  .trend-plot,
  .now {
    height: 200px;
  }

  .now {
    flex-basis: 56px;
  }

  .now-key {
    flex: 1 1 100%;
    flex-flow: row wrap;
    justify-content: flex-start;
    gap: 4px 16px;
    margin: 8px 0 0;
  }
}
</style>
