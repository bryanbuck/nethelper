<template>
  <v-container fluid class="pa-4">
    <div class="d-flex flex-wrap align-center ga-2 mb-4">
      <v-btn icon="mdi-arrow-left" variant="text" to="/reports" aria-label="All reports" />
      <div>
        <h1 class="text-h4 font-weight-bold">{{ report?.title || 'Report' }}</h1>
        <div v-if="report" class="text-body-2 text-medium-emphasis">{{ periodText }}</div>
      </div>
      <v-spacer />
      <ActionButton variant="outlined" icon="mdi-printer-outline" label="Print or save as PDF" :disabled="!report || loading || Boolean(error)" @click="print" />
      <ActionButton variant="outlined" icon="mdi-refresh" label="Refresh" :loading="loading" @click="load" />
    </div>

    <div class="d-flex flex-wrap ga-2 mb-4">
      <v-select v-for="f in filterFields" :key="f.key" :model-value="filters[f.key]" :items="f.items" :label="f.label" :clearable="f.clearable" class="report-filter" density="compact" variant="outlined" hide-details @update:model-value="setFilter(f.key, $event)" />
    </div>

    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-4">
      {{ error }}
      <template #append><v-btn variant="text" size="small" @click="load">Retry</v-btn></template>
    </v-alert>
    <v-progress-linear v-if="loading && !report" indeterminate color="primary" />

    <div v-if="report" :class="{ stale: loading || error }">
      <ReportHeadline :items="report.headline" />
      <v-card v-for="s in shownSeries" :key="s.key" class="mb-4">
        <v-card-title class="text-subtitle-1 font-weight-medium">{{ s.title }}</v-card-title>
        <v-card-text><StatusDaysChart :points="s.points" /></v-card-text>
      </v-card>
      <ReportTable v-for="t in report.tables" :key="`${report.id}-${t.key}`" :table="t" @export="exportTable" />
      <v-card v-if="report.notes.length" variant="tonal">
        <v-card-title class="text-subtitle-1 font-weight-medium">About these figures</v-card-title>
        <v-card-text>
          <ul class="pl-4">
            <li v-for="n in report.notes" :key="n">{{ n }}</li>
          </ul>
        </v-card-text>
      </v-card>
    </div>
    <ReportPrint v-if="report && printing" :report="report" :scope="scope" />
  </v-container>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ActionButton from '@/components/common/ActionButton.vue'
import ReportHeadline from '@/components/reports/ReportHeadline.vue'
import ReportPrint from '@/components/reports/ReportPrint.vue'
import ReportTable from '@/components/reports/ReportTable.vue'
import StatusDaysChart from '@/components/reports/StatusDaysChart.vue'
import reportsService from '@/services/reports.service'
import deviceService from '@/services/device.service'
import { useGroupsStore } from '@/stores/groups'
import { vendorOptions } from '@/models/vendors'
import { DEFAULT_PERIOD, NO_SITE, PERIOD_OPTIONS, csvName, formatDay, madeText, monthOption, printTitle, tableCsv } from '@/models/reports'
import { downloadCsv, toCsv } from '@/utils/csv'

const route = useRoute()
const router = useRouter()
const groupsStore = useGroupsStore()

const report = ref(null)
const loading = ref(false)
const error = ref('')
const sites = ref([])
const savedMonths = ref([])
const printing = ref(false)
let seq = 0

const one = (value) => (typeof value === 'string' && value ? value : null)
// The URL holds the filters, so a report can be bookmarked and shared.
const filters = computed(() => ({
  period: one(route.query.period) || DEFAULT_PERIOD,
  site: one(route.query.site),
  group: one(route.query.group),
  vendor: one(route.query.vendor),
  class: one(route.query.class) || 'network'
}))

const periodItems = computed(() => {
  const items = [...PERIOD_OPTIONS, ...savedMonths.value.map(monthOption)]
  return items.some((p) => p.value === filters.value.period)
    ? items : [...items, { value: filters.value.period, title: report.value?.period.label || filters.value.period }]
})
const filterFields = computed(() => [
  { key: 'period', label: 'Period', items: periodItems.value },
  { key: 'site', label: 'Site', clearable: true, items: [...sites.value.map((s) => ({ value: s, title: s })), { value: NO_SITE, title: 'No site' }] },
  { key: 'group', label: 'Group', clearable: true, items: groupsStore.sorted.map((g) => ({ value: g.id, title: g.name })) },
  { key: 'vendor', label: 'Vendor', clearable: true, items: vendorOptions.map((v) => ({ value: v.value, title: v.title || v.label })) },
  // Watched devices (printers, cameras...) are only pinged: no firmware or config to report.
  ...(route.params.id === 'availability'
    ? [{ key: 'class', label: 'Devices', items: [{ value: 'network', title: 'Network devices' }, { value: 'watched', title: 'Watched devices' }] }] : [])
])

const shownSeries = computed(() => report.value.series.filter((s) => s.points.length))
const periodText = computed(() => {
  const { from, to, timeZone } = report.value.period
  return `${formatDay(from)} to ${formatDay(to)} (${timeZone}) · ${madeText(report.value)}`
})

function setFilter (key, value) {
  const query = { ...route.query, [key]: value || undefined }
  router.replace({ query })
}

async function load () {
  const mine = ++seq
  loading.value = true
  error.value = ''
  try {
    const result = await reportsService.run(route.params.id, filters.value)
    if (mine === seq) {
      report.value = result
      printing.value = false
    }
  } catch (err) {
    if (mine === seq) error.value = err.userMessage || 'Failed to load the report'
  } finally {
    if (mine === seq) loading.value = false
  }
}

// What is on paper: the filters of the report shown, in words.
const scope = computed(() => filterFields.value.filter((f) => f.key !== 'period' && report.value.filters[f.key] && report.value.filters[f.key] !== 'network')
  .map((f) => `${f.label}: ${f.items.find((i) => i.value === report.value.filters[f.key])?.title || report.value.filters[f.key]}`))

// The paper layout is only built to be printed: a long table is a lot of rows
// to keep around. Ctrl+P comes through beforeprint alone, and Vue updates the
// page as soon as that handler returns; window.print() would not wait.
let screenTitle = null
async function print () {
  printing.value = true
  await nextTick()
  window.print()
}
function beforePrint () {
  if (!report.value) return
  printing.value = true
  screenTitle ??= document.title
  document.title = printTitle(report.value)
}
function afterPrint () {
  if (screenTitle !== null) document.title = screenTitle
  screenTitle = null
}

function exportTable (table) {
  const { headers, rows } = tableCsv(table)
  downloadCsv(csvName(report.value, table), toCsv(headers, rows))
}

watch(() => [route.params.id, JSON.stringify(filters.value)], ([id], [oldId]) => {
  if (!id) return // leaving the page
  if (id !== oldId) report.value = null
  load()
})

onMounted(() => {
  window.addEventListener('beforeprint', beforePrint)
  window.addEventListener('afterprint', afterPrint)
  load()
  // The filters still work without these lists; the report itself reports a dead server.
  deviceService.getLocations().then((list) => { sites.value = list }).catch(() => {})
  reportsService.list().then((l) => { savedMonths.value = l.savedMonths }).catch(() => {})
  groupsStore.ensureGroups().catch(() => {})
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeprint', beforePrint)
  window.removeEventListener('afterprint', afterPrint)
  afterPrint()
})
</script>

<style scoped>
.report-filter {
  flex: 1 1 160px;
  max-width: 240px;
}

.stale {
  opacity: 0.6;
}

@media (max-width: 599.98px) {
  .report-filter {
    max-width: none;
  }
}
</style>
