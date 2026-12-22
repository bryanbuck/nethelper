<template>
  <!-- The last 30 days from the summary report; each figure opens the report behind it -->
  <div v-if="items.length">
    <div class="d-flex flex-wrap align-center ga-2 mb-2">
      <h2 class="text-subtitle-1 font-weight-medium">Last 30 days</h2>
      <v-spacer />
      <v-btn variant="text" size="small" to="/reports/summary">Network summary</v-btn>
    </div>
    <ReportHeadline :items="items" :link-of="(h) => LINKS[h.key]" />
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import ReportHeadline from '@/components/reports/ReportHeadline.vue'
import reportsService from '@/services/reports.service'

const LINKS = { availability: '/reports/availability', backups: '/reports/config-protection', mixedFirmware: '/reports/inventory' }

const report = ref(null)
const items = computed(() => (report.value?.headline || []).filter((h) => LINKS[h.key]))

onMounted(async () => {
  try {
    report.value = await reportsService.run('summary', { period: '30d' })
  } catch {
    // Extras on this page: the Reports page says what went wrong.
  }
})
</script>
