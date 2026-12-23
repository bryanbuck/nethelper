<template>
  <v-container fluid class="pa-4">
    <div class="page-header">
      <div class="page-heading">
        <h1 class="page-title">Reports</h1>
        <p class="page-subtitle">
          The whole network over a week, a month or a year, across every vendor and cloud.
        </p>
      </div>
    </div>
    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-4">
      {{ error }}
      <template #append><v-btn variant="text" size="small" @click="load">Retry</v-btn></template>
    </v-alert>
    <v-progress-linear v-if="loading" indeterminate color="primary" />
    <v-row>
      <v-col v-for="r in reports" :key="r.id" cols="12" sm="6">
        <v-card class="h-100" :to="`/reports/${r.id}`" :prepend-icon="REPORT_ICONS[r.id] || 'mdi-file-chart-outline'" :title="r.title">
          <v-card-text>{{ r.description }}</v-card-text>
        </v-card>
      </v-col>
    </v-row>
  </v-container>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import reportsService from '@/services/reports.service'
import { REPORT_ICONS } from '@/models/reports'

const reports = ref([])
const loading = ref(false)
const error = ref('')

async function load () {
  loading.value = true
  error.value = ''
  try {
    reports.value = (await reportsService.list()).reports
  } catch (err) {
    error.value = err.userMessage || 'Failed to load the reports'
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>
